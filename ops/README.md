# ops —— 生产机（124.221.0.97 / C:\wwwroot\game60）运维脚本副本

这里的文件与生产机 `C:\wwwroot\game60\` 上的同名文件保持逐字节一致，改这里后手动 scp 上传。

| 文件 | 生产机路径 | 作用 |
|---|---|---|
| `restart-g60.ps1` | `C:\wwwroot\game60\restart-g60.ps1` | 5555 服务的管理入口（v2，2026-12-28） |
| `start-server.bat` | `C:\wwwroot\game60\server\start-server.bat` | 唯一守护进程：失败 3 秒后自动 `npm run start` 重拉；顶部带单实例守卫 |

## restart-g60.ps1 行为

- `-Check`：**只检查，不杀进程**。5555 有监听且 `/version.json` 200 → 直接返回；没人监听且无守护 → 拉起 `start-server.bat`；有守护但服务暂时没起来 → 最多等 20 秒。
- 不带参数（重启）：只杀 5555 监听进程树，由守护进程循环 3 秒后重拉；**只有完全没有任何守护进程时才新起 `start-server.bat`**，避免多守护并存。
- 每次执行都写入 `C:\wwwroot\game60\ops-supervisor.log`（ASCII 单行）。

## 计划任务（2026-12-28 整理后）

| 任务 | 状态 | 触发 | 动作 |
|---|---|---|---|
| `g60restart` | Ready | 开机 + 手动 | `restart-g60.ps1`（重启） |
| `g60check` | Ready | 每 5 分钟 | `restart-g60.ps1 -Check`（健康检查 / 自愈） |
| `admin5566` | Running | 开机 | 5566 管理后台（不动） |
| `g60restart2` / `rg60` / `g60run` / `Game60ServerStart` | Disabled | — | 旧的重复入口，已停用（配置备份在服务器 `C:\wwwroot\game60-backups\20261228-ops-hardening\task-*.xml`） |

`luefengWatchdog` / `luefengRestart` 属于另一个站（luefplays.site），与本项目无关，未改动。

## start-server.bat 单实例守卫

启动时用 PowerShell 沿父进程链找到“正在执行本 bat 的 cmd”，再用 CIM 统计其它命令行含 `start-server.bat` 的 `cmd.exe`；已有守护则打印 `[SKIP]` 并 `exit /b 0`，不会执行后面的“清端口 5555”步骤。CIM 查询异常时 fail-open（放行）。
