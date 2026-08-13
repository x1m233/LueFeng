@echo off
title Fast Deploy (no pause)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-fast.ps1"
exit /b %ERRORLEVEL%
