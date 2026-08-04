# 服务器后台启动脚本 - 使用计划任务
$taskName = "JunhaoServerStart"
$batPath = "C:\wwwroot\junhaoPK.com\server\server\start-headless.bat"

# 创建一次性计划任务
schtasks /create /tn $taskName /tr $batPath /sc once /st 00:00 /ru Administrator /rp "Yufanaini999" /f 2>$null

# 立即运行
schtasks /run /tn $taskName

# 等待3秒后删除任务
Start-Sleep -Seconds 3
schtasks /delete /tn $taskName /f 2>$null

Write-Output "Server start triggered"
