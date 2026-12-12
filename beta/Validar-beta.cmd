@echo off
setlocal
cd /d "%~dp0"
if not exist "runtime\node.exe" (
  echo Extrae primero el paquete completo.
  pause
  exit /b 2
)
"runtime\node.exe" "beta\start.mjs" --self-test || goto error
"runtime\node.exe" --test "dashboard\checks.mjs" || goto error
set "STM_BINARY=%~dp0bin\sql-time-machine.exe"
"runtime\node.exe" --test "test\history-mcp.test.mjs" || goto error
"runtime\node.exe" "dashboard\benchmark.mjs" || goto error
echo.
echo VALIDACION COMPLETADA. Sin cambios en repositorios ni servidores.
pause
exit /b 0
:error
echo La validacion encontro un error. Conserva este mensaje para diagnostico.
pause
exit /b 2
