@echo off
setlocal EnableExtensions
title Build Eazy PDF Editor
cd /d "%~dp0"

echo Step 1: checking the tools...
where pnpm >nul 2>&1
if errorlevel 1 (
  echo pnpm was not found. Trying to enable it through Corepack...
  call corepack enable pnpm >nul 2>&1
  where pnpm >nul 2>&1
  if errorlevel 1 (
    echo Please install pnpm from https://pnpm.io/installation and run this file again.
    goto fail
  )
)
where cargo >nul 2>&1
if errorlevel 1 (
  echo Rust was not found. Please install it from https://rustup.rs and run this file again.
  goto fail
)

for /f "usebackq delims=" %%v in (`node -p "require('./src-tauri/tauri.conf.json').version"`) do set "VER=%%v"
if not defined VER goto fail

echo Step 2: installing packages (internet needed the first time)...
call pnpm install
if errorlevel 1 goto fail

echo Step 3: building the printer helper...
call cargo build --release --manifest-path printer-helper\Cargo.toml
if errorlevel 1 goto fail
set "EAZY_PRINTER_HELPER=%CD%\printer-helper\target\release\EazyPrintWatcher.exe"

echo Step 4: building Eazy PDF Editor %VER% and its installer...
call pnpm tauri build
if errorlevel 1 goto fail

echo Step 5: copying the installer and portable files to the Release folder...
if not exist "Release" mkdir "Release"
del /q "Release\EazyPDFEditor_*_Setup.exe" "Release\EazyPDFEditor_*_Portable.exe" 2>nul
set "SETUP="
for %%f in ("src-tauri\target\release\bundle\nsis\*_%VER%_x64-setup.exe") do set "SETUP=%%f"
if not defined SETUP (
  echo The installer file was not found.
  goto fail
)
copy /y "%SETUP%" "Release\EazyPDFEditor_%VER%_Setup.exe" >nul
if errorlevel 1 goto fail
copy /y "src-tauri\target\release\EazyPDFEditor.exe" "Release\EazyPDFEditor_%VER%_Portable.exe" >nul
if errorlevel 1 goto fail
if exist "dist" rmdir /s /q "dist"

echo.
echo DONE. Files in the Release folder:
echo   EazyPDFEditor_%VER%_Setup.exe     (installer)
echo   EazyPDFEditor_%VER%_Portable.exe  (no installation needed)
explorer "Release"
pause
exit /b 0

:fail
echo.
echo The build stopped. Please send the message shown above.
pause
exit /b 1
