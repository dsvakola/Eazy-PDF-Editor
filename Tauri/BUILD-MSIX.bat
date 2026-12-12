@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Build Eazy PDF Editor MSIX
cd /d "%~dp0"

rem Store identity (the same publisher id as the earlier MSIX settings). To test-install on this
rem computer, set EAZY_PFX (a code-signing .pfx) and EAZY_PFX_PASSWORD before running this file,
rem and set EAZY_PUBLISHER to the certificate's subject. Without them the package is left
rem unsigned, which is what you upload to the Microsoft Store.
if not defined EAZY_PUBLISHER set "EAZY_PUBLISHER=CN=E5EAB892-17BA-4AC0-A205-3AE9F2BA13DD"

echo Step 1: finding the Windows SDK tools...
set "MAKEAPPX="
for /f "delims=" %%f in ('dir /b /s /o-n "%ProgramFiles(x86)%\Windows Kits\10\bin\makeappx.exe" 2^>nul ^| findstr /i "\\x64\\"') do if not defined MAKEAPPX set "MAKEAPPX=%%f"
if not defined MAKEAPPX (
  echo makeappx.exe was not found. Install "Windows 11 SDK" ^(Visual Studio Installer, or https://developer.microsoft.com/windows/downloads/windows-sdk/^) and run this file again.
  goto fail
)
set "SIGNTOOL=%MAKEAPPX:makeappx.exe=signtool.exe%"

for /f "usebackq delims=" %%v in (`node -p "require('./src-tauri/tauri.conf.json').version"`) do set "VER=%%v"
if not defined VER goto fail

echo Step 2: building the app if it is not built yet...
if not exist "src-tauri\target\release\EazyPDFEditor.exe" (
  call pnpm install
  if errorlevel 1 goto fail
  call pnpm tauri build --no-bundle
  if errorlevel 1 goto fail
)

echo Step 3: preparing the package folder...
set "STAGE=%TEMP%\EazyPDFEditor-msix-%RANDOM%%RANDOM%"
mkdir "%STAGE%\Assets"
copy /y "src-tauri\target\release\EazyPDFEditor.exe" "%STAGE%\" >nul
if errorlevel 1 goto fail
copy /y "msix\Assets\*.png" "%STAGE%\Assets\" >nul
powershell -NoProfile -Command "(Get-Content -Raw 'msix\AppxManifest.xml').Replace('@VERSION@','%VER%.0').Replace('@PUBLISHER@',$env:EAZY_PUBLISHER) | Set-Content -Encoding UTF8 '%STAGE%\AppxManifest.xml'"
if errorlevel 1 goto fail

echo Step 4: creating the MSIX package...
if not exist "Release" mkdir "Release"
set "OUT=Release\EazyPDFEditor_%VER%.msix"
del /q "%OUT%" 2>nul
"%MAKEAPPX%" pack /d "%STAGE%" /p "%OUT%" /o
if errorlevel 1 goto fail

if defined EAZY_PFX (
  echo Step 5: signing the package...
  "%SIGNTOOL%" sign /fd SHA256 /f "%EAZY_PFX%" /p "%EAZY_PFX_PASSWORD%" "%OUT%"
  if errorlevel 1 goto fail
) else (
  echo Step 5: skipped signing ^(no certificate set^): the package is ready for the Microsoft Store.
)
rmdir /s /q "%STAGE%" 2>nul

echo.
echo DONE. %OUT%
explorer "Release"
pause
exit /b 0

:fail
if defined STAGE if exist "%STAGE%" rmdir /s /q "%STAGE%" 2>nul
echo.
echo The build stopped. Please send the message shown above.
pause
exit /b 1
