# Yijue-LueFeng TS production server restart (port 5555)
# Runs independent of SSH session (invoked via schtasks)
# v0.73.0: TS authoritative server replaces Rust on 5555
$ErrorActionPreference = 'Continue'

Write-Host '=== TS prod server 5555 restart ==='

# 1. Kill leftover processes on 5555
Get-NetTCPConnection -LocalPort 5555 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host ("[CLEAN] PID " + $_.OwningProcess)
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep 2
Write-Host '[CLEANED]'

# 2. Start node.exe with tsx directly (bypass npm.cmd, more reliable under schtasks)
Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' `
  -ArgumentList 'node_modules/tsx/dist/cli.mjs','src/index.ts' `
  -WorkingDirectory 'C:\wwwroot\game60\server' `
  -WindowStyle Hidden `
  -RedirectStandardOutput 'C:\wwwroot\game60\server\out.log' `
  -RedirectStandardError 'C:\wwwroot\game60\server\err.log'
Start-Sleep 5
Write-Host '[STARTED]'

# 3. Verify listening
$listening = netstat -ano | Select-String ':5555' | Select-String 'LISTENING'
if ($listening) {
    Write-Host 'OK 5555 LISTENING:'
    $listening
} else {
    Write-Host '[FAIL] 5555 not listening'
}
