# 掠锋 管理后台正式启动 (v1.3) — 端口 5566, Start-Process 分离 (不被 SSH 杀)
$ErrorActionPreference = 'Continue'
# 先清掉占用 5566 的旧进程
$existing = netstat -ano | Select-String ':5566' | Select-String 'LISTENING'
if ($existing) {
  $oldPid = ($existing -split '\s+')[-1]
  Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
}
Set-Location 'C:\wwwroot\game60\admin\server'
$p = Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList 'C:\wwwroot\game60\server\node_modules\tsx\dist\cli.mjs','C:\wwwroot\game60\admin\server\index.js' -WorkingDirectory 'C:\wwwroot\game60\admin\server' -RedirectStandardOutput 'C:\wwwroot\game60\admin\server\admin.log' -RedirectStandardError 'C:\wwwroot\game60\admin\server\admin.err.log' -PassThru
Write-Host "[ADMIN] started PID=$($p.Id) on 5566"
