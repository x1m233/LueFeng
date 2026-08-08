@echo off
title Yijue-Junhao - Build Deploy Package
cd /d %~dp0..

echo ========================================
echo   Yijue-Junhao Build Deploy Package
echo ========================================
echo.

echo [1/3] Building client (dist) ...
if exist dist rmdir /s /q dist
call npm run build
if errorlevel 1 (
    echo [ERROR] Client build failed.
    pause
    exit /b 1
)

echo [2/3] Generating deploy folder ...
if exist deploy rmdir /s /q deploy
mkdir deploy

robocopy dist deploy\dist /E /NFL /NDL /NJH /NJS >nul
robocopy server deploy\server /E /XD node_modules /NFL /NDL /NJH /NJS >nul
robocopy src deploy\src /E /NFL /NDL /NJH /NJS >nul

echo [3/3] Deploy package ready!
echo.
echo   Location: %~dp0deploy
echo.
echo   deploy folder structure:
echo     deploy\
echo     |-- dist\         (game pages, already built)
echo     |-- src\          (shared core used by server)
echo     `-- server\       (online server)
echo         `-- start-server.bat  (one-click start on server)
echo.
echo   Usage: upload the whole deploy folder to your server,
echo   then double-click server\start-server.bat on the server.
echo.
pause
