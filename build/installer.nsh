; Eazy PDF Editor installer additions: the "Eazy PDF Editor" printer.
; The printer uses Windows' own "Microsoft Print To PDF" driver with a file port.
; EazyPrintWatcher.exe opens every printed document in Eazy PDF Editor.

!macro customInit
  nsExec::Exec 'taskkill /F /IM EazyPrintWatcher.exe /T'
!macroend

!macro customInstall
  SetRegView 64
  nsExec::Exec 'taskkill /F /IM EazyPrintWatcher.exe /T'
  ExecWait '"$INSTDIR\resources\EazyPrintWatcher.exe" --install' $0
  ${If} $0 == 2
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Eazy PDF Editor printer could not be added because the Windows feature $\"Microsoft Print to PDF$\" is turned off.$\r$\n$\r$\nTurn it on in Control Panel > Programs > Turn Windows features on or off, then run this installer again." /SD IDOK
  ${ElseIf} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Eazy PDF Editor printer could not be added. Details are in C:\ProgramData\EazyPDFEditor\printer-setup.log" /SD IDOK
  ${EndIf}
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "EazyPDFEditorPrinter" '"$INSTDIR\resources\EazyPrintWatcher.exe"'
!macroend

!macro customUnInstall
  SetRegView 64
  nsExec::Exec 'taskkill /F /IM EazyPrintWatcher.exe /T'
  ${IfNot} ${isUpdated}
    ExecWait '"$INSTDIR\resources\EazyPrintWatcher.exe" --uninstall'
    DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "EazyPDFEditorPrinter"
    SetShellVarContext current
    RMDir /r "$LOCALAPPDATA\EazyPDFEditor"
    MessageBox MB_YESNO|MB_ICONQUESTION "Do you also want to delete your Eazy PDF Editor user data?$\r$\n$\r$\nThis removes your settings, recent files list, saved signatures and saved notes and edits. Your PDF files and printed documents are not touched." /SD IDNO IDNO keep_user_data
      RMDir /r "$APPDATA\Eazy PDF Editor"
      RMDir /r "$APPDATA\eazy-pdf-editor"
    keep_user_data:
  ${EndIf}
!macroend
