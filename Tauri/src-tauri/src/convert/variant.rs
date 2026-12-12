//! Late-bound COM automation (IDispatch), the way Office is meant to be scripted: properties
//! and methods are looked up by name, so any installed Office version works.
use std::mem::ManuallyDrop;
use std::thread;
use std::time::Duration;
use windows::Win32::Foundation::{
    DISP_E_EXCEPTION, DISP_E_PARAMNOTFOUND, VARIANT_FALSE, VARIANT_TRUE,
};
use windows::Win32::System::Com::{
    DISPATCH_FLAGS, DISPATCH_METHOD, DISPATCH_PROPERTYGET, DISPATCH_PROPERTYPUT, DISPPARAMS,
    EXCEPINFO, IDispatch,
};
use windows::Win32::System::Ole::DISPID_PROPERTYPUT;
use windows::Win32::System::Variant::{
    VARENUM, VARIANT, VT_BOOL, VT_BSTR, VT_DISPATCH, VT_ERROR, VT_I2, VT_I4, VariantClear,
};
use windows::core::{BSTR, GUID, HRESULT, PCWSTR};

/// Office is busy (for example still starting up): the call is tried again.
const RPC_E_CALL_REJECTED: HRESULT = HRESULT(0x8001_0001_u32 as i32);
const RPC_E_SERVERCALL_RETRYLATER: HRESULT = HRESULT(0x8001_010A_u32 as i32);
const LOCALE_USER_DEFAULT: u32 = 0x0400;

/// A COM error with the text Office gave for it.
#[derive(Debug, Clone)]
pub struct ComError {
    pub code: HRESULT,
    pub text: String,
}

impl ComError {
    pub fn new(code: HRESULT, text: impl Into<String>) -> Self {
        ComError {
            code,
            text: text.into(),
        }
    }
}

impl From<windows::core::Error> for ComError {
    fn from(e: windows::core::Error) -> Self {
        ComError::new(e.code(), e.message())
    }
}

pub type ComResult<T> = Result<T, ComError>;

/// An owned VARIANT, cleared when dropped.
pub struct Var(VARIANT);

impl Var {
    fn with_type(vt: VARENUM) -> VARIANT {
        let mut v = VARIANT::default();
        // SAFETY: writing the tag of a zeroed VARIANT.
        unsafe { (*v.Anonymous.Anonymous).vt = vt };
        v
    }

    pub fn empty() -> Self {
        Var(VARIANT::default())
    }

    pub fn int(i: i32) -> Self {
        let mut v = Self::with_type(VT_I4);
        // SAFETY: the tag says VT_I4.
        unsafe { (*v.Anonymous.Anonymous).Anonymous.lVal = i };
        Var(v)
    }

    pub fn bool(b: bool) -> Self {
        let mut v = Self::with_type(VT_BOOL);
        // SAFETY: the tag says VT_BOOL.
        unsafe {
            (*v.Anonymous.Anonymous).Anonymous.boolVal =
                if b { VARIANT_TRUE } else { VARIANT_FALSE }
        };
        Var(v)
    }

    pub fn str(s: &str) -> Self {
        let mut v = Self::with_type(VT_BSTR);
        // SAFETY: the tag says VT_BSTR; the BSTR is owned by the VARIANT and freed by VariantClear.
        unsafe { (*v.Anonymous.Anonymous).Anonymous.bstrVal = ManuallyDrop::new(BSTR::from(s)) };
        Var(v)
    }

    /// An optional argument that is left out.
    pub fn missing() -> Self {
        let mut v = Self::with_type(VT_ERROR);
        // SAFETY: the tag says VT_ERROR.
        unsafe { (*v.Anonymous.Anonymous).Anonymous.scode = DISP_E_PARAMNOTFOUND.0 };
        Var(v)
    }

    fn vt(&self) -> VARENUM {
        // SAFETY: reading the tag.
        unsafe { self.0.Anonymous.Anonymous.vt }
    }

    pub fn as_i32(&self) -> Option<i32> {
        // SAFETY: each field is read only under its own tag.
        unsafe {
            let inner = &self.0.Anonymous.Anonymous.Anonymous;
            match self.vt() {
                VT_I4 => Some(inner.lVal),
                VT_I2 => Some(i32::from(inner.iVal)),
                _ => None,
            }
        }
    }

    pub fn into_disp(self) -> Option<Disp> {
        if self.vt() != VT_DISPATCH {
            return None;
        }
        // SAFETY: the tag says VT_DISPATCH; the interface is cloned (AddRef) before the
        // VARIANT releases its own reference in Drop.
        let d = unsafe { (*self.0.Anonymous.Anonymous.Anonymous.pdispVal).clone() };
        d.map(Disp)
    }
}

impl Drop for Var {
    fn drop(&mut self) {
        // SAFETY: the VARIANT is owned and was made by this module or by COM.
        unsafe {
            let _ = VariantClear(&mut self.0);
        }
    }
}

/// An Office object.
#[derive(Clone)]
pub struct Disp(pub IDispatch);

impl Disp {
    fn id_of(&self, name: &str) -> ComResult<i32> {
        let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let names = [PCWSTR(wide.as_ptr())];
        let mut id = 0i32;
        // SAFETY: one name in, one id out; the name buffer lives for the call.
        unsafe {
            self.0.GetIDsOfNames(
                &GUID::zeroed(),
                names.as_ptr(),
                1,
                LOCALE_USER_DEFAULT,
                &mut id,
            )
        }
        .map_err(|e| ComError::new(e.code(), format!("Office does not know \"{name}\".")))?;
        Ok(id)
    }

    fn invoke(&self, name: &str, flags: DISPATCH_FLAGS, mut args: Vec<Var>) -> ComResult<Var> {
        let id = self.id_of(name)?;
        // IDispatch takes the arguments in reverse order.
        args.reverse();
        // Shallow copies: VARIANT has no destructor, so these never free what `args` owns.
        // SAFETY: plain bitwise reads of initialised VARIANTs.
        let mut raw: Vec<VARIANT> = args
            .iter()
            .map(|a| unsafe { std::ptr::read(&a.0) })
            .collect();
        let mut put_id = DISPID_PROPERTYPUT;
        let is_put = flags == DISPATCH_PROPERTYPUT;
        let params = DISPPARAMS {
            rgvarg: if raw.is_empty() {
                std::ptr::null_mut()
            } else {
                raw.as_mut_ptr()
            },
            rgdispidNamedArgs: if is_put {
                &mut put_id
            } else {
                std::ptr::null_mut()
            },
            cArgs: raw.len() as u32,
            cNamedArgs: u32::from(is_put),
        };
        let mut tries = 0;
        loop {
            let mut result = Var::empty();
            let mut info = EXCEPINFO::default();
            // SAFETY: `params` points at `raw`, which lives until after the call; the result
            // and exception info are owned here and released below.
            let r = unsafe {
                self.0.Invoke(
                    id,
                    &GUID::zeroed(),
                    LOCALE_USER_DEFAULT,
                    flags,
                    &params,
                    Some(&mut result.0),
                    Some(&mut info),
                    None,
                )
            };
            let description = take_excepinfo(&mut info);
            match r {
                Ok(()) => return Ok(result),
                Err(e)
                    if (e.code() == RPC_E_CALL_REJECTED
                        || e.code() == RPC_E_SERVERCALL_RETRYLATER)
                        && tries < 300 =>
                {
                    tries += 1;
                    thread::sleep(Duration::from_millis(100));
                }
                Err(e) => {
                    let text = if e.code() == DISP_E_EXCEPTION && !description.is_empty() {
                        description
                    } else {
                        e.message()
                    };
                    let code = if e.code() == DISP_E_EXCEPTION && info.scode != 0 {
                        HRESULT(info.scode)
                    } else {
                        e.code()
                    };
                    return Err(ComError::new(code, text));
                }
            }
        }
    }

    pub fn get(&self, name: &str) -> ComResult<Var> {
        self.invoke(name, DISPATCH_PROPERTYGET, Vec::new())
    }

    pub fn obj(&self, name: &str) -> ComResult<Disp> {
        self.get(name)?
            .into_disp()
            .ok_or_else(|| ComError::new(HRESULT(0), format!("Office gave no \"{name}\".")))
    }

    pub fn put(&self, name: &str, v: Var) -> ComResult<()> {
        self.invoke(name, DISPATCH_PROPERTYPUT, vec![v]).map(|_| ())
    }

    /// Calls a method; `args` are in the documented order (missing ones with [`Var::missing`]).
    pub fn call(&self, name: &str, args: Vec<Var>) -> ComResult<Var> {
        self.invoke(name, DISPATCH_METHOD | DISPATCH_PROPERTYGET, args)
    }

    /// `collection.Item(index)`.
    pub fn item(&self, index: i32) -> ComResult<Disp> {
        self.call("Item", vec![Var::int(index)])?
            .into_disp()
            .ok_or_else(|| ComError::new(HRESULT(0), "Office gave no item."))
    }
}

/// Takes the strings out of an EXCEPINFO (so they are freed) and returns the description.
fn take_excepinfo(info: &mut EXCEPINFO) -> String {
    if let Some(fill) = info.pfnDeferredFillIn {
        // SAFETY: the server asked for its fill-in function to be called before reading.
        let _ = unsafe { fill(info) };
    }
    // SAFETY: the BSTRs are owned by the caller after Invoke; each is taken exactly once.
    let (source, desc, help) = unsafe {
        (
            ManuallyDrop::take(&mut info.bstrSource),
            ManuallyDrop::take(&mut info.bstrDescription),
            ManuallyDrop::take(&mut info.bstrHelpFile),
        )
    };
    drop(source);
    drop(help);
    desc.to_string().trim().to_string()
}
