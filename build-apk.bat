@echo off
REM One-click APK build + archive to ..\apk\ with version & date
setlocal
set JAVA_HOME=D:\jdk-21.0.2
set ANDROID_HOME=D:\androidsdk
set PATH=%JAVA_HOME%\bin;%PATH%

cd /d "%~dp0android"

echo ============================================
echo  Building debug APK...
echo ============================================
call gradlew.bat assembleDebug --no-daemon
if errorlevel 1 (
    echo.
    echo  BUILD FAILED. Fix errors above and retry.
    exit /b 1
)

set SRC=app\build\outputs\apk\debug\app-debug.apk
for /f %%i in ('powershell -NoProfile -Command "(Select-String -Path '..\src\config\changelog.ts' -Pattern \"CURRENT_VERSION = '([0-9.]+)'\").Matches[0].Groups[1].Value"') do set VER=%%i
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set D=%%i

if not exist "%~dp0apk" mkdir "%~dp0apk"
set DEST=%~dp0apk\junhao-v%VER%-%D%-debug.apk
copy /y "%SRC%" "%DEST%" >nul

echo.
echo ============================================
echo  BUILD SUCCESSFUL
echo  APK archived: %DEST%
echo ============================================
pause
