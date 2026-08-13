# Yijue-LueFeng TS production server restart + supervisor (port 5555)
# v0.99.0 (AI-05 运维加固):
#   - 崩溃自动拉起: 本脚本以监督循环驻留, node 退出后 3s 自动重启 (此前崩溃即永久下线)
#   - 防双监督竞态: supervisor.pid 文件记录监督进程 PID, 重启时先杀旧监督
#   - -Check 模式: 仅巡检 5555 是否在监听 (供计划任务 g60check 每 5 分钟调用, 监督也死时兜底拉起)
# 用法:
#   powershell -NoProfile -ExecutionPolicy Bypass -File restart-g60.ps1           # 重启 + 驻留监督
#   powershell -NoProfile -ExecutionPolicy Bypass -File restart-g60.ps1 -Check    # 巡检 (计划任务)
param([switch]$Check)
$ErrorActionPreference = 'Continue'
$serverDir = 'C:\wwwroot\game60\server'
$pidFile = "$serverDir\supervisor.pid"

function Test-5555 {
    return (netstat -ano | Select-String ':5555' | Select-String 'LISTENING') -ne $null
}

if ($Check) {
    if (Test-5555) {
        Write-Host "[CHECK] $(Get-Date -Format o) OK 5555 LISTENING"
        exit 0
    }
    Write-Host "[CHECK] $(Get-Date -Format o) 5555 not listening → full restart"
} else {
    # 部署/手动重启: 先杀掉旧监督进程 (避免双监督竞态), 稍后再杀监听进程
    if (Test-Path $pidFile) {
        $old = Get-Content $pidFile -ErrorAction SilentlyContinue
        if ($old -match '^\d+$') {
            Stop-Process -Id ([int]$old) -Force -ErrorAction SilentlyContinue
            Write-Host "[SUP] stopped old supervisor pid=$old"
        }
        Remove-Item $pidFile -ErrorAction SilentlyContinue
    }
    Start-Sleep 1
}

# 杀 5555 监听残留 (旧 node 进程)
Get-NetTCPConnection -LocalPort 5555 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host ("[CLEAN] PID " + $_.OwningProcess)
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}
Start-Sleep 2
Write-Host '[CLEANED]'

# 监督循环: node 退出(崩溃)后 3s 自动拉起; 循环退出时清理 pid 文件
[System.IO.File]::WriteAllText($pidFile, "$PID")
Write-Host "[SUP] supervisor pid=$PID started (node 崩溃后 3s 自动拉起)"
try {
    while ($true) {
        $p = Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' `
            -ArgumentList 'node_modules/tsx/dist/cli.mjs','src/index.ts' `
            -WorkingDirectory $serverDir `
            -WindowStyle Hidden `
            -PassThru `
            -RedirectStandardOutput "$serverDir\out.log" `
            -RedirectStandardError "$serverDir\err.log"
        Write-Host "[SUP] node started pid=$($p.Id)"
        $p.WaitForExit()
        Write-Host "[SUP] node exited code=$($p.ExitCode) at $(Get-Date -Format o) → 3s 后自动重启"
        Start-Sleep 3
    }
} finally {
    Remove-Item $pidFile -ErrorAction SilentlyContinue
}
