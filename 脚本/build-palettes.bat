@echo off
REM Build three APKs with different color palettes (A/B/C) for visual comparison
REM Each APK has a unique applicationId suffix so they can coexist on one device
setlocal enabledelayedexpansion

set JAVA_HOME=D:\jdk-21.0.2
set ANDROID_HOME=D:\androidsdk
set PATH=%JAVA_HOME%\bin;%PATH%

cd /d "%~dp0.."

REM Extract version and date
for /f %%i in ('powershell -NoProfile -Command "(Select-String -Path 'src\config\changelog.ts' -Pattern \"CURRENT_VERSION = '([0-9.]+)'\").Matches[0].Groups[1].Value"') do set VER=%%i
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd"') do set D=%%i

if not exist "%~dp0..\apk" mkdir "%~dp0..\apk"
set ASSETS=android\app\src\main\assets\public

REM === Palette A (default, no applicationId suffix) ===
echo ============================================
echo  [1/3] Palette A (blue vs red)
echo ============================================
set VITE_PALETTE=A
call npm run build
if errorlevel 1 ( echo  Vite build FAILED for A & exit /b 1 )
robocopy "dist" "%ASSETS%" /MIR /NFL /NDL /NJH /NJS >nul 2>&1
pushd android
call gradlew.bat assembleDebug --no-daemon
if errorlevel 1 ( echo  Gradle build FAILED for A & exit /b 1 )
popd
copy /y android\app\build\outputs\apk\debug\app-debug.apk "%~dp0..\apk\junhao-v%VER%-%D%-palette-A-debug.apk" >nul
echo  Done: junhao-v%VER%-%D%-palette-A-debug.apk
echo.

REM === Palette B (cyan vs orange, suffix=b) ===
echo ============================================
echo  [2/3] Palette B (cyan vs orange)
echo ============================================
set VITE_PALETTE=B
call npm run build
if errorlevel 1 ( echo  Vite build FAILED for B & exit /b 1 )
robocopy "dist" "%ASSETS%" /MIR /NFL /NDL /NJH /NJS >nul 2>&1
pushd android
call gradlew.bat assembleDebug -PpaletteSuffix=b --no-daemon
if errorlevel 1 ( echo  Gradle build FAILED for B & exit /b 1 )
popd
copy /y android\app\build\outputs\apk\debug\app-debug.apk "%~dp0..\apk\junhao-v%VER%-%D%-palette-B-debug.apk" >nul
echo  Done: junhao-v%VER%-%D%-palette-B-debug.apk
echo.

REM === Palette C (cyan vs magenta, suffix=c) ===
echo ============================================
echo  [3/3] Palette C (cyan vs magenta)
echo ============================================
set VITE_PALETTE=C
call npm run build
if errorlevel 1 ( echo  Vite build FAILED for C & exit /b 1 )
robocopy "dist" "%ASSETS%" /MIR /NFL /NDL /NJH /NJS >nul 2>&1
pushd android
call gradlew.bat assembleDebug -PpaletteSuffix=c --no-daemon
if errorlevel 1 ( echo  Gradle build FAILED for C & exit /b 1 )
popd
copy /y android\app\build\outputs\apk\debug\app-debug.apk "%~dp0..\apk\junhao-v%VER%-%D%-palette-C-debug.apk" >nul
echo  Done: junhao-v%VER%-%D%-palette-C-debug.apk
echo.

REM Restore default Palette A dist for development
set VITE_PALETTE=A
call npm run build >nul 2>&1

echo ============================================
echo  ALL 3 PALETTE APKs BUILT
echo  Archives in apk\ folder:
echo    junhao-v%VER%-%D%-palette-A-debug.apk
echo    junhao-v%VER%-%D%-palette-B-debug.apk
echo    junhao-v%VER%-%D%-palette-C-debug.apk
echo ============================================
pause
