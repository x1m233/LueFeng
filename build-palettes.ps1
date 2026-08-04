# Build three APKs with different color palettes (A/B/C)
$env:JAVA_HOME = "D:\jdk-21.0.2"
$env:ANDROID_HOME = "D:\androidsdk"
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"

Set-Location "d:\game"

# Extract version and date
$ver = (Select-String -Path 'src\config\changelog.ts' -Pattern "CURRENT_VERSION = '([0-9.]+)'").Matches[0].Groups[1].Value
$date = Get-Date -Format yyyyMMdd
Write-Host "Version: $ver  Date: $date"

if (-not (Test-Path "apk")) { New-Item -ItemType Directory "apk" | Out-Null }
$assets = "android\app\src\main\assets\public"

function Build-Palette($key, $suffix) {
    Write-Host ""
    Write-Host "============================================"
    Write-Host "  Building Palette $key ..."
    Write-Host "============================================"

    $env:VITE_PALETTE = $key
    npm run build 2>&1 | Write-Host
    if ($LASTEXITCODE -ne 0) { Write-Host "Vite build FAILED for $key"; exit 1 }

    robocopy "dist" $assets /MIR /NFL /NDL /NJH /NJS | Out-Null

    Push-Location android
    if ($suffix) {
        .\gradlew.bat assembleDebug -PpaletteSuffix=$suffix --no-daemon 2>&1 | Write-Host
    } else {
        .\gradlew.bat assembleDebug --no-daemon 2>&1 | Write-Host
    }
    if ($LASTEXITCODE -ne 0) { Write-Host "Gradle build FAILED for $key"; Pop-Location; exit 1 }
    Pop-Location

    $dest = "apk\junhao-v$ver-$date-palette-$key-debug.apk"
    Copy-Item "android\app\build\outputs\apk\debug\app-debug.apk" $dest -Force
    Write-Host "  Done: $dest"
}

Build-Palette "A" ""
Build-Palette "B" "b"
Build-Palette "C" "c"

# Restore default Palette A dist for development
$env:VITE_PALETTE = "A"
npm run build 2>&1 | Out-Null

Write-Host ""
Write-Host "============================================"
Write-Host "  ALL 3 PALETTE APKs BUILT"
Write-Host "  Archives in apk\ folder:"
Write-Host "    junhao-v$ver-$date-palette-A-debug.apk"
Write-Host "    junhao-v$ver-$date-palette-B-debug.apk"
Write-Host "    junhao-v$ver-$date-palette-C-debug.apk"
Write-Host "============================================"
