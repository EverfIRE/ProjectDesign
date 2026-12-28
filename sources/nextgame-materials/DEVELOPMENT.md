# 材质助手开发与其他宿主

团队安装优先使用[桌面端统一市场](README.md)。本目录由本仓库 1.1.0（`c613b55`）迁入，原独立市场为 nextgame-ta。1.2.0 起仅由根市场发布。源码与 GameBuddy 模板在此维护，发布副本在仓库根的 `plugins/nextgame-materials`。

## 维护和验证

从本目录执行以下命令。先同步两个清单及根 README 版本。新增运行资源时更新 build.py 的清单。离线检查使用临时目录和模拟导出器，不调用 UE。

```powershell
python -B verify.py
python -B build.py
python -B build.py --check
```

按仓库 AGENTS.md 分别用全新 CODEX_HOME 验收本地和远端市场安装。再从已安装的 .mcp.json 启动服务，确认能列出六个工具。发布只提交源码、发布文件、根清单和说明。更新普通资产后显式同步本机快照即可。

## 可选入口

以下命令从本目录运行。先将 `$project` 设为包含 NextGame.uproject 的可信工程绝对路径。安装器准备隔离 SDK、绑定工程并盘点磁盘。可以加 `--alias other`，避免覆盖 default。保留旧参数 `--disk-only`。后续查询指定 project 别名。

- **GameBuddy 原生** 运行 `python -B install.py $project --gamebuddy`。在「插件 → 安装插件 → 浏览本地文件」选择输出的 ZIP，原生 ID 为 `nextgame.materials`。该 ZIP 仅适用于本机当前用户，引用用户目录下按内容固定的服务副本。更新时重新生成并安装，保留对应 Python 和用户数据目录。
- **本地 Codex 市场开发** 将 `$codex` 设为可执行文件路径，在独立 CODEX_HOME 运行 `python -B install.py $project --codex $codex`。从本地注册整个 AiToolSet，保留仓库。市场中已使用远端来源时无需执行。
- **通用 stdio** 运行 `python -B install.py $project`，将输出的 mcpServers 条目合入宿主配置并保留源码目录。代码更新后重启服务。
- **仅绑定工作区** 运行 `python -B src/library.py --bind $project --project other --disk-only`。同名别名会更新本机配置。多入口使用相同的 NEXTGAME_MATERIALS_HOME，共享工程绑定和缓存。
