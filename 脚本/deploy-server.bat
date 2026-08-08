@echo off
title Deploy Yijue-Junhao server
echo ============================================
echo  Deploy to server 124.221.0.97
echo  (upload + restart + verify port 5555)
echo ============================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-server.ps1"

echo.
pause
