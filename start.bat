@echo off
rem TabSync launcher - double-click to build (first run) and start the server.
cd /d "%~dp0"

if not exist "dist\index.html" (
    echo Building frontend (first run)...
    call deno task setup
    if errorlevel 1 (
        echo Build failed. Make sure Deno is installed and on PATH.
        pause
        exit /b 1
    )
)

rem Open the app in Chrome after a short delay so the server can boot.
start "" cmd /c "timeout /t 4 /nobreak >nul & start chrome http://localhost:47777"

echo ============================================
echo  TabSync server starting...
echo  App:  http://localhost:47777
echo  Keep this window open. Close it to stop.
echo ============================================
echo.

deno task start
