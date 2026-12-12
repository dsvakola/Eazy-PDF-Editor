@echo off
setlocal EnableExtensions
title Build Eazy PDF Editor
cd /d "%~dp0"

echo Step 1: checking pnpm...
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

echo Step 1b: checking Rust (needed for the printer helper)...
where cargo >nul 2>&1
if errorlevel 1 (
  echo Rust was not found. Please install it from https://rustup.rs and run this file again.
  goto fail
)

for /f "usebackq delims=" %%v in (`node -p "require('./package.json').version"`) do set "VER=%%v"
if not defined VER goto fail
set "TMPOUT=%TEMP%\EazyPDFEditor-build-%RANDOM%%RANDOM%"

echo Step 2: installing packages (internet needed the first time)...
call pnpm install
if errorlevel 1 goto fail

echo Step 3: building version %VER%...
call cargo build --release --manifest-path printer-helper\Cargo.toml
if errorlevel 1 goto fail
call pnpm run copy-libs
if errorlevel 1 goto fail
call pnpm exec electron-builder --win --config.directories.output="%TMPOUT%"
if errorlevel 1 goto fail

echo Step 4: copying the installer and portable files to the Release folder...
if not exist "Release" mkdir "Release"
if exist "Release\win-unpacked" rmdir /s /q "Release\win-unpacked"
del /q "Release\*.blockmap" "Release\*.yml" "Release\*.yaml" "Release\Eazy PDF Editor *.exe" 2>nul
copy /y "%TMPOUT%\EazyPDFEditor_%VER%_Setup.exe" "Release\" >nul
if errorlevel 1 goto fail
copy /y "%TMPOUT%\EazyPDFEditor_%VER%_Portable.exe" "Release\" >nul
if errorlevel 1 goto fail
rmdir /s /q "%TMPOUT%" 2>nul

echo.
echo DONE. Files in the Release folder:
echo   EazyPDFEditor_%VER%_Setup.exe     (installer)
echo   EazyPDFEditor_%VER%_Portable.exe  (no installation needed)
explorer "Release"
pause
exit /b 0

:fail
if defined TMPOUT if exist "%TMPOUT%" rmdir /s /q "%TMPOUT%" 2>nul
echo.
echo The build stopped. Please send the message shown above.
pause
exit /b 1
