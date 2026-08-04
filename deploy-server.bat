@echo off
title 一键部署到服务器
echo ============================================
echo  一键部署到服务器 124.221.0.97
echo  (自动上传 + 安装依赖 + 重启服务器)
echo ============================================
echo.

echo [1/6] 清理服务器旧文件...
ssh -o StrictHostKeyChecking=no Administrator@124.221.0.97 "rmdir /s /q C:\wwwroot\junhaoPK.com\server\dist 2>nul & rmdir /s /q C:\wwwroot\junhaoPK.com\server\src 2>nul & rmdir /s /q C:\wwwroot\junhaoPK.com\server\server\src 2>nul & mkdir C:\wwwroot\junhaoPK.com\server\server\src 2>nul & echo CLEANED"
if errorlevel 1 (
    echo [失败] 无法连接服务器, 请先运行 setup-ssh.bat 配置免密登录
    pause
    exit /b 1
)

echo [2/6] 上传 dist (前端产物)...
scp -r -q -o StrictHostKeyChecking=no D:\game\deploy\dist Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/

echo [3/6] 上传 server 代码和配置...
scp -r -q -o StrictHostKeyChecking=no D:\game\deploy\server\src\* Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/server/src/
scp -q -o StrictHostKeyChecking=no D:\game\deploy\server\start-server.bat Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/server/
scp -q -o StrictHostKeyChecking=no D:\game\deploy\server\start-headless.bat Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/server/
scp -q -o StrictHostKeyChecking=no D:\game\deploy\server\package.json Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/server/
scp -q -o StrictHostKeyChecking=no D:\game\deploy\server\tsconfig.json Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/server/

echo [4/6] 上传 src (共享核心代码)...
scp -r -q -o StrictHostKeyChecking=no D:\game\deploy\src Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/

echo [5/6] 上传启动脚本...
scp -q -o StrictHostKeyChecking=no D:\game\deploy\start-server.bat Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/
scp -q -o StrictHostKeyChecking=no D:\game\deploy\remote-restart.bat Administrator@124.221.0.97:C:/wwwroot/junhaoPK.com/server/

echo [6/6] 远程安装依赖并重启服务器...
ssh -o StrictHostKeyChecking=no Administrator@124.221.0.97 "cmd /c C:\wwwroot\junhaoPK.com\server\remote-restart.bat"

echo.
echo ============================================
echo  部署完成! 服务器已自动重启
echo ============================================
pause
