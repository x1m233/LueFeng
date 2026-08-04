@echo off
REM ========== Server Remote Restart Script ==========
cd /d C:\wwwroot\junhaoPK.com\server

echo [1/3] Stop old server process...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr /r /c:":5555 .*LISTENING"') do (
    echo Killing PID %%a...
    taskkill /f /pid %%a >nul 2>nul
)
ping -n 2 127.0.0.1 >nul

echo [2/3] Start server in background...
schtasks /create /tn JunhaoServerStart /tr C:\wwwroot\junhaoPK.com\server\server\start-headless.bat /sc once /st 23:59 /ru Administrator /rp Yufanaini999 /f >nul 2>nul
schtasks /run /tn JunhaoServerStart

echo [3/3] Wait for startup...
ping -n 9 127.0.0.1 >nul
schtasks /delete /tn JunhaoServerStart /f >nul 2>nul
netstat -ano | findstr /r /c:":5555 .*LISTENING"
if errorlevel 1 (
    echo [WARNING] Port 5555 not listening yet, server may still be starting...
) else (
    echo [OK] Server is running on port 5555!
)
