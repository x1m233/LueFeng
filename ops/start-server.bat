@echo off
title Yijue-Junhao Online Server Launcher
REM ---------- Single-instance supervisor guard (v2) ----------
powershell -NoProfile -Command "try{ $p=(Get-CimInstance Win32_Process -Filter ('ProcessId=' + $PID)).ParentProcessId; $self=0; for($i=0;$i -lt 5 -and $p;$i++){ $x=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $p); if(-not $x){break}; if($x.Name -eq 'cmd.exe' -and $x.CommandLine -match 'start-server\.bat'){ $self=$x.ProcessId; break }; $p=$x.ParentProcessId }; $o=@(Get-CimInstance Win32_Process -Filter 'Name=''cmd.exe''' | Where-Object { $_.CommandLine -match 'start-server\.bat' -and $_.ProcessId -ne $self }); if($o.Count -gt 0){ exit 1 } else { exit 0 } }catch{ exit 0 }"
if errorlevel 1 (
    echo [SKIP] another start-server.bat supervisor is already running - exiting duplicate.
    exit /b 0
)
cd /d %~dp0

REM ---------- 0. Locate server dir (run from root or server dir) ----------
if exist server\package.json cd server
if not exist package.json (
    echo [ERROR] package.json not found in %cd%
    echo         Please put this bat inside the server folder,
    echo         or at the same level as the server folder.
    pause
    exit /b 1
)

echo ========================================
echo   Yijue-Junhao Online Server Launcher
echo ========================================
echo.

REM ---------- 1. Check Node.js ----------
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Please install: https://nodejs.org/
    pause
    exit /b 1
)

REM ---------- 2. Check shared core src (required by server imports) ----------
if exist ..\src\core\Hero.ts goto :scok
if exist ..\..\src\core\Hero.ts goto :scok
echo [ERROR] Shared core not found: ..\src\core\Hero.ts
echo         The server imports ../../src/core/..., so the deploy\src
echo         folder must sit next to the server folder.
echo.
echo         Expected layout:
echo           root\
echo           |-- dist\
echo           |-- server\   (this folder)
echo           `-- src\core\Hero.ts
echo.
pause
exit /b 1
:scok

REM ---------- 3. Check dist (root, nested root, or here) ----------
if exist ..\dist\index.html goto :distok
if exist ..\..\dist\index.html goto :distok
if exist dist\index.html goto :distok
echo [WARNING] dist\index.html not found! (checked ..\dist, ..\..\dist, dist)
echo           Upload the deploy\dist folder next to this folder.
echo.
set /p GO=Continue starting server anyway? [y/n]:
if /i not "%GO%"=="y" exit /b 1

:distok
REM ---------- 4. Install dependencies if tsx / better-sqlite3 (v1.0.0 账号系统) is missing ----------
if not exist node_modules\.bin\tsx.cmd goto :setup
if not exist node_modules\better-sqlite3 goto :setup
goto :setupok

:setup
echo [SETUP] Installing dependencies, please wait...
call npm install --include=dev
if errorlevel 1 (
    echo [ERROR] Dependency install failed. Check network and retry.
    pause
    exit /b 1
)

:setupok
REM ---------- 5. Free port 5555 (kill stale server process) ----------
for /f "tokens=5" %%a in ('netstat -ano ^| findstr /r /c:":5555 .*LISTENING"') do (
    echo [CLEAN] Stopping old process on port 5555 PID %%a...
    taskkill /f /pid %%a >nul 2>nul
)
timeout /t 1 >nul

REM ---------- 6. Start (v0.99.0: 崩溃自动拉起 — 进程退出后 3s 重启; 连按两次 Ctrl+C 可终止) ----------
:loop
echo [START] Port 5555
echo   Local:   http://localhost:5555/
echo   Public:  http://124.221.0.97:5555/
echo.
echo   Press Ctrl+C twice to stop the server
echo.
call npm run start
echo.
echo [SUP] 服务器进程已退出 (exit %errorlevel%) — 3 秒后自动重启...
timeout /t 3 >nul
goto loop
