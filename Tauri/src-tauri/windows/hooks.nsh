; Eazy PDF Editor 3 - installer additions.
; Copyright (C) 2026 Vidyasagar Academy - GPL-3.0-or-later
;
; * Replaces an installed version 2 (Electron) quietly; its settings are kept and taken over
;   by version 3 on first start.
; * Adds the "Eazy PDF Editor" printer: Windows' own "Microsoft Print To PDF" driver with a file
;   port. EazyPrintWatcher.exe (started with Windows) opens every printed document in the editor.
; * The uninstaller removes the printer; it deletes your settings only when you tick
;   "Delete the application data" on its first page.
;
; The printer helper is built by BUILD-INSTALLER.bat; its path arrives in EAZY_PRINTER_HELPER.

!define EAZY_RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define EAZY_V2_UNINSTALLER "Uninstall Eazy PDF Editor.exe"

!macro EAZY_STOP_WATCHER
  nsExec::Exec 'taskkill /F /IM EazyPrintWatcher.exe /T'
  Pop $0
!macroend

; Quietly removes version 2 from `dir` (its uninstaller keeps the user's settings when silent).
!macro EAZY_REMOVE_V2 dir
  ${If} ${FileExists} "${dir}\${EAZY_V2_UNINSTALLER}"
    DetailPrint "Removing Eazy PDF Editor version 2..."
    ExecWait '"${dir}\${EAZY_V2_UNINSTALLER}" /S _?=${dir}' $0
    Delete "${dir}\${EAZY_V2_UNINSTALLER}"
    RMDir /r "${dir}\resources"
    RMDir /r "${dir}\locales"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  SetRegView 64
  !insertmacro EAZY_STOP_WATCHER
  !insertmacro EAZY_REMOVE_V2 "$INSTDIR"
  ${If} "$INSTDIR" != "$PROGRAMFILES64\Eazy PDF Editor"
    !insertmacro EAZY_REMOVE_V2 "$PROGRAMFILES64\Eazy PDF Editor"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  SetRegView 64
  SetOutPath "$INSTDIR\resources"
  File "/oname=EazyPrintWatcher.exe" "$%EAZY_PRINTER_HELPER%"
  SetOutPath "$INSTDIR"
  DetailPrint "Adding the Eazy PDF Editor printer..."
  ExecWait '"$INSTDIR\resources\EazyPrintWatcher.exe" --install' $0
  ${If} $0 == 2
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Eazy PDF Editor printer could not be added because the Windows feature $\"Microsoft Print to PDF$\" is turned off.$\r$\n$\r$\nTurn it on in Control Panel > Programs > Turn Windows features on or off, then run this installer again." /SD IDOK
  ${ElseIf} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Eazy PDF Editor printer could not be added. Details are in C:\ProgramData\EazyPDFEditor\printer-setup.log" /SD IDOK
  ${EndIf}
  WriteRegStr HKLM "${EAZY_RUNKEY}" "EazyPDFEditorPrinter" '"$INSTDIR\resources\EazyPrintWatcher.exe"'
  ; Start the watcher now for the signed-in user (not as administrator).
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\resources\EazyPrintWatcher.exe"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  SetRegView 64
  !insertmacro EAZY_STOP_WATCHER
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\resources\EazyPrintWatcher.exe" --uninstall'
    DeleteRegValue HKLM "${EAZY_RUNKEY}" "EazyPDFEditorPrinter"
  ${EndIf}
  Delete "$INSTDIR\resources\EazyPrintWatcher.exe"
  RMDir "$INSTDIR\resources"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    SetShellVarContext current
    ; Printed documents waiting to be opened (never the user's saved files).
    RMDir /r "$LOCALAPPDATA\EazyPDFEditor"
    ${If} $DeleteAppDataCheckboxState = 1
      ; Settings of version 2 that version 3 took over.
      RMDir /r "$APPDATA\Eazy PDF Editor"
      RMDir /r "$APPDATA\eazy-pdf-editor"
    ${EndIf}
    SetShellVarContext all
  ${EndIf}
!macroend
