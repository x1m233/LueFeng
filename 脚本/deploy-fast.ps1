# 掠锋 fast deploy (PowerShell) — 集成者快速部署 v0.98.2+
# 优化点: 跳过 robocopy 暂存中转 (直接 scp 本地目录), 无 pause, 一次跑完
# 与 deploy-server.ps1 等价行为: 清理远端 → 上传 dist/src/server → 重启验证 5555
# 注意: 必须用 Windows OpenSSH 全路径 (Git Bash 的 /usr/bin/scp 不认 Windows 路径)
$ErrorActionPreference = 'Continue'
$G = 'E:\掠锋\game-主线'
$RH = 'Administrator@124.221.0.97'
$RDP = 'C:/wwwroot/game60'
$SSH = 'C:\Windows\System32\OpenSSH\ssh.exe'
$SCP = 'C:\Windows\System32\OpenSSH\scp.exe'

Write-Host '=== FAST DEPLOY 124.221.0.97 ==='

Write-Host '[1/6] Clean remote old files...'
& $SSH -o StrictHostKeyChecking=no $RH "rmdir /s /q C:\wwwroot\game60\dist 2>nul & rmdir /s /q C:\wwwroot\game60\server\src 2>nul & rmdir /s /q C:\wwwroot\game60\src 2>nul & mkdir C:\wwwroot\game60\server\src 2>nul & echo CLEANED"
if ($LASTEXITCODE -ne 0) { Write-Host '[FAIL] Cannot connect to server.'; exit 1 }

Write-Host '[2/6] Upload dist (frontend)...'
& $SCP -r -q -o StrictHostKeyChecking=no "$G\dist" "${RH}:${RDP}/"

Write-Host '[3/6] Upload server source...'
& $SCP -r -q -o StrictHostKeyChecking=no "$G\server\src" "${RH}:${RDP}/server/"
if ($LASTEXITCODE -ne 0) { Write-Host '[FAIL] server src 上传失败 (scp exit ' $LASTEXITCODE ') — 已中止, 服务器未重启'; exit 1 }
& $SCP -q -o StrictHostKeyChecking=no "$G\server\start-server.bat" "$G\server\package.json" "$G\server\tsconfig.json" "${RH}:${RDP}/server/"
# 上传完整性校验: 远端 src/index.ts + admin/admin-server.ts 必须存在 (防静默半部署搞挂服务器)
$check = & $SSH -o StrictHostKeyChecking=no $RH "if exist C:\wwwroot\game60\server\src\index.ts (if exist C:\wwwroot\game60\server\src\admin\admin-server.ts (echo SRC-OK) else (echo SRC-MISSING)) else (echo SRC-MISSING)"
Write-Host "[3/6 校验] $check"
if ($check -notmatch 'SRC-OK') { Write-Host '[FAIL] server src 上传不完整 — 已中止, 服务器未重启 (请检查磁盘空间/网络后重试)'; exit 1 }

Write-Host '[4/6] Upload shared core src...'
& $SCP -r -q -o StrictHostKeyChecking=no "$G\src" "${RH}:${RDP}/"

Write-Host '[5/6] Upload launcher scripts + restart...'
& $SCP -q -o StrictHostKeyChecking=no "$G\deploy\start-server.bat" "$G\deploy\remote-restart.bat" "${RH}:${RDP}/"
& $SSH -o StrictHostKeyChecking=no $RH "schtasks /create /tn g60restart /tr `"powershell -NoProfile -ExecutionPolicy Bypass -File C:\wwwroot\game60\restart-g60.ps1`" /sc once /st 23:59 /f /ru SYSTEM >nul 2>&1 & schtasks /run /tn g60restart >nul 2>&1 & echo RESTART-TRIGGERED"

Write-Host '[6/6] Verify port 5555...'
Start-Sleep -Seconds 6
& $SSH -o StrictHostKeyChecking=no $RH "netstat -ano | findstr :5555 | findstr LISTENING"
Write-Host '=== FAST DEPLOY DONE ==='
