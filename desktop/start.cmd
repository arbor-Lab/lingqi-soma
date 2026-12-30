@echo off
setlocal
set "HERE=%~dp0"
set "ELECTRON=%HERE%..\tools\electron\electron.exe"
if not exist "%ELECTRON%" set "ELECTRON=%HERE%node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON%" (
  echo Electron not found.
  echo Run: cd desktop ^&^& npm install
  echo Or place an Electron runtime at tools\electron\electron.exe
  exit /b 1
)
start "" "%ELECTRON%" "%HERE%"
