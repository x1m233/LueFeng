@echo off
title SSH 免密配置 (仅需运行一次)
echo ============================================
echo  SSH 免密配置 (仅需运行一次)
echo ============================================
echo.
echo 将把本机公钥上传到服务器, 以后部署免输密码
echo.
echo 请输入 Administrator 密码 (输入时看不到字符, 正常现象):
echo.
type "%USERPROFILE%\.ssh\id_rsa.pub" | ssh -o StrictHostKeyChecking=no Administrator@124.221.0.97 "echo. >> C:\ProgramData\ssh\administrators_authorized_keys & findstr /v /c:\"\" C:\ProgramData\ssh\administrators_authorized_keys > nul"
echo.
if errorlevel 1 (
    echo [失败] 配置失败, 请检查密码或网络
) else (
    echo [成功] 配置完成! 以后部署不再需要输密码
)
pause
