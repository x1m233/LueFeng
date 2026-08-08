@echo off
REM One-click APK build: vite build + sync dist to android assets + gradle + archive
setlocal
set JAVA_HOME=D:\jdk-21.0.2
set ANDROID_HOME=D:\androidsdk
set PATH=%JAVA_HOME%\bin;%PATH%

cd /d "%~dp0.."

echo ============================================
echo  [1/4] Vite build (tsc + vite build)...
echo ============================================
call npm run build
if errorlevel 1 (
    echo.
    echo  VITE BUILD FAILED. Fix errors above and retry.
    exit /b 1
)

echo.
echo ============================================
echo  [2/4] Sync dist to android assets/public...
echo ============================================
robocopy "dist" "android\app\src\main\assets\public" /MIR /NFL /NDL /NJH /NJS >nul
if errorlevel 8 (
    echo  ROBOCOPY FAILED.
    exit /b 1
)

echo.
echo ============================================
echo  [3/4] Gradle assembleDebug...
echo ============================================
cd /d "%~dp0..\android"
call gradlew.bat assembleDebug --no-daemon
if errorlevel 1 (
    echo.
    echo  GRADLE BUILD FAILED. Fix errors above and retry.
    exit /b 1
)

echo.
echo ============================================
echo  [4/4] Archive APK...
echo ============================================
set SRC=app\build\outputs\apk\debug\app-debug.apk
for /f "tokens=2 delims='" %%a in ('findstr /C:"CURRENT_VERSION = " ..\src\config\changelog.ts') do set VER=%%a
for /f "delims=" %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set D=%%i

if not exist "%~dp0..\apk" mkdir "%~dp0..\apk"
set DEST=%~dp0..\apk\junhao-v%VER%-%D%-debug.apk
copy /y "%SRC%" "%DEST%" >nul

echo.
echo ============================================
echo  BUILD SUCCESSFUL
echo  APK archived: %DEST%
echo ============================================
pause
