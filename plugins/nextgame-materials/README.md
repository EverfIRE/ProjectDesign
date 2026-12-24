# NextGame 材质助手

连接公司内网并确认有仓库读取权限。在桌面端选择 **插件 → 添加 → 添加插件市场**，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支选 `main`。从 **AiToolSet** 安装 **NextGame 材质助手**（`nextgame-materials`）。已添加市场的用户直接选择插件。CLI 可用 `codex plugin add nextgame-materials@aitoolset`。

若从 `nextgame-ta` 或 GameBuddy 本地安装迁入，请先停用旧入口，避免旧版查询自动导出。仅启用一个来源，重开宿主并在新会话确认版本为 1.3.0。当前版本复用已有工程绑定、SDK 和本机快照。

## 运行环境与绑定

宿主 PATH 中需有 Python 3.11+，建议 3.12。已通过旧版安装器配置相同 Python 主次版本及 SDK 的用户可跳过依赖安装。新用户用 PowerShell 将 SDK 装到助手专用目录，需要访问 Python 包源。

```powershell
$pyVersion = python -c "import sys; print('%d.%d' % sys.version_info[:2])"
python -m pip install --upgrade --only-binary=:all: --target "$HOME\.nextgame-materials\runtime\$pyVersion" "mcp==1.30.0"
```

首次绑定时，在包含 `NextGame.uproject` 的可信工程根目录打开 PowerShell，执行下行并重开宿主。显式读图会运行该工程的 `Tools/nxue/nxue.py`，请核对目录来源。

```powershell
[Environment]::SetEnvironmentVariable('NEXTGAME_MATERIALS_PROJECT', (Get-Location).Path, 'User')
```

已通过本地安装器或 CLI 绑定的 default 优先。若设置 `NEXTGAME_MATERIALS_HOME`，请使用绝对路径，并将上面的 SDK 目录同步改为该路径下的 runtime 子目录。项目别名、SQLite 和历史记录仅保存在本机，按工程根与 Git 分支隔离。

## 使用顺序

1. 用 `materials_projects` 核对工作区，`materials_guide` 查看 workflow、functions、pipelines、contracts 或 maintenance，再用 `materials_search` 检索资产、用途、端口和直接参数。规范也可通过 `nextgame://guide/{topic}` 读取。
2. 查询、详情和历史只扫描已保存包的 SHA-256 与本地索引，未保存的编辑不会反映在快照中。首次读图和保存后显式调用 `materials_sync`。需同一工程已启动 UE、NxUEAgent、UE Python 与 VibeUE MaterialNodeService。助手不写 UE 资产。
3. `materials_sync` 默认增量刷新变化项和受影响的调用者。`disk_only=true` 仅盘点磁盘。更换外部 shader、纹理、平台或画质并重载后使用 `full=true`。若导出中断，检查 warning、errors 和 paused。排除原因后用 `retry_failed=true` 重试。全量同步也会跳过指纹未变的暂停项。
4. `materials_inspect` 接受唯一资产名或包路径，支持 summary、ports、parameters、dependencies、graph、performance。检查 pending、observed 和 purpose_source。反向引用仅覆盖库内已索引的包。统计反映导出时的默认材质，实例变体和 GPU 耗时需另查。`materials_history` 最多保留 100 条同步事件。

## 可选的 SDC 设计知识

材质助手可独立运行。使用 Keeper 的项目将知识根目录限定为 `Plugins/GameMaterials/Content/SDCMaterials`。只有该目录下同时存在 `docs/project-design/index.md` 和 `manifest.json` 时，检索、详情和同步才返回 `keeper` 路径及图包指纹对比状态。宿主按需使用该根目录和模块 `sdc-materials` 调用 Keeper 的 `query_context`。助手没有 Keeper 依赖，也不会自动调用或写入 Keeper。

用 `materials_guide(topic="sdc", project="default")` 获取当前工程的文本摘要。它每次读取已保存图的索引，索引不完整时先提示同步。配套资源只列文件名。摘要可独立阅读，授权维护时保存为 SDC 根目录下的 `SDCReference.md` 后再刷新 Keeper。图包指纹不覆盖外部资源或未保存的编辑。资产改动不需要重装助手。

通用规范、助手代码或发布文件变更才随 AiToolSet 更新。个人 ZIP、绑定、SDK、缓存和原始图留在本机。
