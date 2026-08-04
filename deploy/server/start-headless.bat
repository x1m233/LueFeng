@echo off
REM ========== 后台无交互启动脚本 ==========
cd /d C:\wwwroot\junhaoPK.com\server

REM ---------- 检查环境 ----------
if not exist server\package.json (
    echo [ERROR] server\package.json not found
    exit /b 1
)

cd server

REM ---------- 检查 Node.js ----------
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found
    exit /b 1
)

REM ---------- 检查共享核心 ----------
if exist ..\src\core\Hero.ts goto :scok
echo [ERROR] Shared core not found
exit /b 1
:scok

REM ---------- 安装依赖 ----------
if not exist node_modules\.bin\tsx.cmd (
    echo [SETUP] Installing dependencies...
    call npm install --include=dev
    if errorlevel 1 (
        echo [ERROR] npm install failed
        exit /b 1
    )
)

REM ---------- 杀掉旧进程 ----------
for /f "tokens=5" %%a in ('netstat -ano ^| findstr /r /c:":5555 .*LISTENING"') do (
    echo [CLEAN] Killing PID %%a...
    taskkill /f /pid %%a >nul 2>nul
)
timeout /t 1 >nul

REM ---------- 启动 ----------
echo [START] Starting server on port 5555...
call npm run start
