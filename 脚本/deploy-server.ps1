# 掠锋 deploy script (PowerShell)
# Uploads dist+src+server to 124.221.0.97, restarts Node server (5555 正式服).
# 5556 已让位给 Rust 权威服务器 (game-copy, 独立部署到 C:\yjh\), 本脚本不再处理.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File deploy-server.ps1
$ErrorActionPreference = 'Continue'
$G = 'E:\掠锋\game-封存'
$RH = 'Administrator@124.221.0.97'
$RDP = 'C:/wwwroot/junhaoPK.com/server'

Write-Host '============================================'
Write-Host '  Deploy to server 124.221.0.97'
Write-Host '============================================'

Write-Host '[1/6] Clean remote old files...'
ssh -o StrictHostKeyChecking=no $RH "rmdir /s /q C:\wwwroot\junhaoPK.com\server\dist 2>nul & rmdir /s /q C:\wwwroot\junhaoPK.com\server\src 2>nul & rmdir /s /q C:\wwwroot\junhaoPK.com\server\server\src 2>nul & mkdir C:\wwwroot\junhaoPK.com\server\server\src 2>nul & echo CLEANED"
if ($LASTEXITCODE -ne 0) {
    Write-Host '[FAIL] Cannot connect to server.'
    exit 1
}

Write-Host '[2/6] Stage local files...'
robocopy "$G\dist" "$G\deploy\dist" /MIR /NFL /NDL /NJH /NJS
robocopy "$G\src" "$G\deploy\src" /MIR /NFL /NDL /NJH /NJS
robocopy "$G\server\src" "$G\deploy\server\src" /MIR /NFL /NDL /NJH /NJS

Write-Host '[3/6] Upload dist (frontend)...'
scp -r -q -o StrictHostKeyChecking=no "$G\deploy\dist" "${RH}:${RDP}/"

Write-Host '[4/6] Upload server source...'
scp -r -q -o StrictHostKeyChecking=no "$G\deploy\server\src\*" "${RH}:${RDP}/server/src/"
scp -q -o StrictHostKeyChecking=no "$G\server\start-server.bat" "$G\server\package.json" "$G\server\tsconfig.json" "${RH}:${RDP}/server/"

Write-Host '[5/6] Upload shared core src...'
scp -r -q -o StrictHostKeyChecking=no "$G\deploy\src" "${RH}:${RDP}/"

Write-Host '[6/6] Upload launcher scripts + restart...'
scp -q -o StrictHostKeyChecking=no "$G\deploy\start-server.bat" "$G\deploy\remote-restart.bat" "${RH}:${RDP}/"
ssh -o StrictHostKeyChecking=no $RH "C:\wwwroot\junhaoPK.com\server\remote-restart.bat"

Write-Host ''
Write-Host '============================================'
Write-Host '  DEPLOY DONE - verify port 5555 above'
Write-Host '============================================'
