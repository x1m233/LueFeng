# 掠锋 测试服部署 (PowerShell) — 上传到 C:/wwwroot/game60-test, 5560 端口独立进程
# 与 deploy-fast.ps1 等价流程, 目标目录/端口不同; 正式服 5555 不受影响
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File deploy-test.ps1
$ErrorActionPreference = 'Continue'
$G = 'E:\掠锋\game-主线'
$RH = 'Administrator@124.221.0.97'
$RDP = 'C:/wwwroot/game60-test'
$SSH = 'C:\Windows\System32\OpenSSH\ssh.exe'
$SCP = 'C:\Windows\System32\OpenSSH\scp.exe'

Write-Host '=== DEPLOY TEST SERVER (5560) ==='

# 0. 远端首次部署需建目录 + 从正式服拷 node_modules (ws/tsx 依赖)
Write-Host '[0/6] Ensure remote dirs + node_modules...'
& $SSH -o StrictHostKeyChecking=no $RH "if not exist C:\wwwroot\game60-test mkdir C:\wwwroot\game60-test & if not exist C:\wwwroot\game60-test\server\node_modules xcopy /e /i /q /y C:\wwwroot\game60\server\node_modules C:\wwwroot\game60-test\server\node_modules >nul & echo READY"
if ($LASTEXITCODE -ne 0) { Write-Host '[FAIL] Cannot connect to server.'; exit 1 }

Write-Host '[1/6] Clean remote old files...'
& $SSH -o StrictHostKeyChecking=no $RH "rmdir /s /q C:\wwwroot\game60-test\dist 2>nul & rmdir /s /q C:\wwwroot\game60-test\server\src 2>nul & rmdir /s /q C:\wwwroot\game60-test\src 2>nul & mkdir C:\wwwroot\game60-test\server\src 2>nul & echo CLEANED"

Write-Host '[2/6] Upload dist (frontend)...'
& $SCP -r -q -o StrictHostKeyChecking=no "$G\dist" "${RH}:${RDP}/"

Write-Host '[3/6] Upload server source...'
& $SCP -r -q -o StrictHostKeyChecking=no "$G\server\src" "${RH}:${RDP}/server/"
& $SCP -q -o StrictHostKeyChecking=no "$G\server\start-server.bat" "$G\server\package.json" "$G\server\tsconfig.json" "${RH}:${RDP}/server/"

Write-Host '[4/6] Upload shared core src...'
& $SCP -r -q -o StrictHostKeyChecking=no "$G\src" "${RH}:${RDP}/"

Write-Host '[5/6] Upload test restart script + trigger...'
& $SCP -q -o StrictHostKeyChecking=no "$G\脚本\restart-test.ps1" "${RH}:${RDP}/restart-test.ps1"
& $SSH -o StrictHostKeyChecking=no $RH "schtasks /create /tn g60testrestart /tr `"powershell -NoProfile -ExecutionPolicy Bypass -File C:\wwwroot\game60-test\restart-test.ps1`" /sc once /st 23:59 /f /ru SYSTEM >nul 2>&1 & schtasks /run /tn g60testrestart >nul 2>&1 & echo RESTART-TRIGGERED"

Write-Host '[6/6] Verify port 5560...'
Start-Sleep -Seconds 8
& $SSH -o StrictHostKeyChecking=no $RH "netstat -ano | findstr :5560 | findstr LISTENING"
Write-Host '=== DEPLOY TEST DONE (5560) ==='
