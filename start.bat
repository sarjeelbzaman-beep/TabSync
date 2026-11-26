@echo off
setlocal
rem TabSync launcher - double-click to build (first run) and start the server.
cd /d "%~dp0"

set "PORT=47777"
set "APPURL=http://localhost:%PORT%"

rem If a server is already listening on the port, do NOT start a second one: it
rem would crash with "EADDRINUSE: address already in use" and the window would
rem close before you could read it. Just open the running app instead.
set "RUNNING="
for /f "tokens=*" %%L in ('netstat -ano -p tcp ^| findstr /c:"LISTENING" ^| findstr /c:":%PORT% "') do set "RUNNING=1"

if defined RUNNING (
    echo.
    echo TabSync already looks like it is running at %APPURL%
    echo ^(another TabSync window is probably still open^).
    echo.
    echo Opening it in your browser...
    echo Close that other TabSync window first if you want to restart it.
    ping -n 4 127.0.0.1 >nul
    start "" chrome %APPURL%
    exit /b 0
)

rem Make sure Deno is available, otherwise give a readable message.
where deno >nul 2>&1
if errorlevel 1 (
    echo.
    echo ERROR: "deno" was not found on your PATH.
    echo Install Deno from https://deno.com/ and open a new window.
    echo.
    pause
    exit /b 1
)

if not exist "dist\index.html" (
    echo Building frontend ^(first run^)...
    call deno task setup
    if errorlevel 1 (
        echo.
        echo Build failed. Make sure Deno is installed and on PATH.
        pause
        exit /b 1
    )
)

rem Open the app in Chrome after a short delay so the server can boot.
start "" cmd /c "ping -n 5 127.0.0.1 >nul & start chrome %APPURL%"

echo ============================================
echo  TabSync server starting...
echo  App:  %APPURL%
echo  Keep this window open. Close it to stop.
echo ============================================
echo.

deno task start

rem Only reached if the server stops (crash or Ctrl+C). Keep the window open so
rem the error is readable instead of flashing past.
echo.
echo TabSync server stopped. Exit code: %errorlevel%
echo Press any key to close this window.
pause >nul
