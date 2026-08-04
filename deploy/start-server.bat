@echo off
title Yijue-Junhao - Online Server Launcher (root)
cd /d %~dp0

REM root-level launcher: jump into server folder and start
if not exist server\start-server.bat (
    echo [ERROR] server\start-server.bat not found next to this bat.
    pause
    exit /b 1
)

cd server
call start-server.bat
