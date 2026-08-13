# 掠锋 deploy script (PowerShell)
# Uploads dist+src+server to 124.221.0.97, restarts Node server (5555 正式服).
# 5556 已让位给 Rust 权威服务器 (game-copy, 独立部署到 C:\yjh\), 本脚本不再处理.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File deploy-server.ps1
$ErrorActionPreference = 'Continue'
$G = 'E:\掠锋\game-主线'
$RH = 'Administrator@124.221.0.97'
$RDP = 'C:/wwwroot/game60'

Write-Host '============================================'
Write-Host '  Deploy to server 124.221.0.97'
Write-Host '============================================'

Write-Host '[1/6] Clean remote old files...'
ssh -o StrictHostKeyChecking=no $RH "rmdir /s /q C:\wwwroot\game60\dist 2>nul & rmdir /s /q C:\wwwroot\game60\server\src 2>nul & rmdir /s /q C:\wwwroot\game60\src 2>nul & mkdir C:\wwwroot\game60\server\src 2>nul & echo CLEANED"
if ($LASTEXITCODE -ne 0) {
    Write-Host '[FAIL] Cannot connect to server.'
    exit 1
}

Write-Host '[2/6] Stage local files...'
robocopy "$G\dist" "$G\deploy\dist" /MIR /NFL /NDL /NJH /NJS
robocopy "$G\src" "$G\deploy\src" /MIR /NFL /NDL /NJH /NJS
robocopy "$G\server\src" "$G\deploy\server\src" /MIR /NFL /NDL /NJH /NJS
# v0.99.0: 同步监督/重启脚本副本 (含崩溃自动拉起)
Copy-Item "$G\脚本\restart-g60.ps1" "$G\deploy\restart-g60.ps1" -Force

Write-Host '[3/6] Upload dist (frontend)...'
scp -r -q -o StrictHostKeyChecking=no "$G\deploy\dist" "${RH}:${RDP}/"

Write-Host '[4/6] Upload server source...'
# 注: 不能带 \* 通配符 — scp 不展开 Windows 反斜杠 glob, 会 stat 失败 (2026-08-09 修复)
# 直接传 src 目录 (目标 server/ 已存在 → 落入 server/src/)
scp -r -q -o StrictHostKeyChecking=no "$G\deploy\server\src" "${RH}:${RDP}/server/"
scp -q -o StrictHostKeyChecking=no "$G\server\start-server.bat" "$G\server\package.json" "$G\server\tsconfig.json" "${RH}:${RDP}/server/"

Write-Host '[5/6] Upload shared core src...'
scp -r -q -o StrictHostKeyChecking=no "$G\deploy\src" "${RH}:${RDP}/"

Write-Host '[6/6] Upload launcher scripts + restart...'
scp -q -o StrictHostKeyChecking=no "$G\deploy\start-server.bat" "$G\deploy\remote-restart.bat" "${RH}:${RDP}/"
# v0.99.0: 上传监督脚本 + 注册巡检任务 (每 5 分钟检查 5555, 监督进程也死时兜底拉起)
scp -q -o StrictHostKeyChecking=no "$G\deploy\restart-g60.ps1" "${RH}:${RDP}/"
ssh -o StrictHostKeyChecking=no $RH "schtasks /create /tn g60restart /tr `"powershell -NoProfile -ExecutionPolicy Bypass -File C:\wwwroot\game60\restart-g60.ps1`" /sc once /st 23:59 /f /ru SYSTEM >nul 2>&1 & schtasks /create /tn g60check /tr `"powershell -NoProfile -ExecutionPolicy Bypass -File C:\wwwroot\game60\restart-g60.ps1 -Check`" /sc minute /mo 5 /f /ru SYSTEM >nul 2>&1 & schtasks /run /tn g60restart >nul 2>&1 & echo RUST-RESTART-TRIGGERED"

Write-Host ''
Write-Host '============================================'
Write-Host '  DEPLOY DONE - verify port 5555 above'
Write-Host '============================================'
