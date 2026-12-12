@echo off
setlocal
cd /d "%~dp0"
if not exist "runtime\node.exe" (
  echo No se encuentra el runtime incluido. Extrae primero el paquete completo.
  pause
  exit /b 2
)
"runtime\node.exe" "beta\start.mjs"
set "SCR_EXIT=%ERRORLEVEL%"
if not "%SCR_EXIT%"=="0" pause
exit /b %SCR_EXIT%
