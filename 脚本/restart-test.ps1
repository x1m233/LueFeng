# 掠锋 测试服 (5560) restart — 独立进程, 与正式服 5555 隔离匹配池
# 由 deploy-test.ps1 触发 (schtasks), 独立于 SSH 会话
# 用法: 杀 5560 残留 → PORT=5560 启动 tsx → 验证 5560 监听
$ErrorActionPreference = 'Continue'

Write-Host '=== TEST server 5560 restart ==='

# 1. Kill leftover processes on 5560
Get-NetTCPConnection -LocalPort 5560 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host ("[CLEAN] PID " + $_.OwningProcess)
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep 2
Write-Host '[CLEANED]'

# 2. Start node.exe with tsx directly (bypass npm.cmd, more reliable under schtasks)
#    端口/标识走环境变量: index.ts 参数化后 PORT 未设置默认 5555, 测试服必须显式传 5560
$env:PORT = '5560'
$env:TAG = '掠锋 测试服 (5560)'
Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' `
  -ArgumentList 'node_modules/tsx/dist/cli.mjs','src/index.ts' `
  -WorkingDirectory 'C:\wwwroot\game60-test\server' `
  -WindowStyle Hidden `
  -RedirectStandardOutput 'C:\wwwroot\game60-test\server\out.log' `
  -RedirectStandardError 'C:\wwwroot\game60-test\server\err.log'
Start-Sleep 5
Write-Host '[STARTED]'

# 3. Verify listening
$listening = netstat -ano | Select-String ':5560' | Select-String 'LISTENING'
if ($listening) {
    Write-Host 'OK 5560 LISTENING:'
    $listening
} else {
    Write-Host '[FAIL] 5560 not listening'
    if (Test-Path 'C:\wwwroot\game60-test\server\err.log') { Get-Content 'C:\wwwroot\game60-test\server\err.log' -Tail 10 }
}
