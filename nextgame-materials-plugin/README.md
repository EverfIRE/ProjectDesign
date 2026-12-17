# NextGame 材质助手

独立的本地 MCP 插件。智能体可以读取团队规范、查询当前分支已保存的材质函数和母材质、定位上下游并同步改动。插件不在 UE 工程里安装文件，不依赖 Skill，不开放任意脚本执行工具。编辑、编译、保存仍由宿主使用已有 Unreal MCP 等工具完成。

## 安装到 GameBuddy 或 Codex

解压到固定位置并保留整个目录，包括隐藏的 `.agents/plugins/marketplace.json`。在有 `install.py` 的目录打开 PowerShell。需要 Python 3.11+、pip 和支持本地插件的 Codex。开发机使用 Python 3.12。确保宿主 PATH 中的 python 和安装时使用同一主次版本。仅绑定可信的本地 NextGame 工程，插件会调用其 Tools/nxue/nxue.py。

```powershell
$project = 'D:\UgameDemo\client'
$codex = "$env:LOCALAPPDATA\Programs\GameBuddy\harness\codex\baseline\bin\codex.exe"
python -B .\install.py $project --codex $codex
```

独立 Codex 可将 `$codex` 改为对应可执行文件。安装器在当前用户主目录 `.nextgame-materials/runtime/` 安装 MCP Python SDK，绑定工程，执行首次同步，并在传入 --codex 时注册本地插件源 nextgame-ta 与插件 nextgame-materials。首次安装依赖需要访问配置的 Python 包源。编辑器没开可加 --disk-only。重开宿主会话后查找 nextgame_materials。宿主若单独指定 CODEX_HOME，请在相同环境运行安装器。

## 接入其他 MCP 智能体

运行 `python -B .\install.py $project`，使用末尾输出的 stdio 命令和参数。支持 mcpServers 的宿主可合并输出的条目，保留原有服务器。支持 Agent Plugins 的宿主也可加载 [plugin.json](plugins/nextgame-materials/plugin.json) 与 [mcp.json](plugins/nextgame-materials/mcp.json)。同一宿主只选一种注册方式。安装脚本只处理本机环境，不向外上传 UE 资产或缓存。

## 如何使用

- “用 nextgame_materials 查看当前绑定的工作区，增量同步并列出有哪些函数和母材质发生了变化。”
- “查 MF_UV_SubUVNormal 的输出、默认预览和受影响的母材质，指出修改双帧法线的兼容风险。”
- “按照插件规范设计一个圆环遮罩。先查重，只给方案。”
- “用现有 UE 编辑器工具完成刚才授权的修改。保存后调用 materials_sync，再读回端口与受影响的母材质。”

| 工具 | 行为 |
|---|---|
| materials_projects | 列出本机绑定的工程别名，先确认路径与工作区一致 |
| materials_guide | 读取 workflow、functions、pipelines、contracts 或 maintenance。也可读取 nextgame://guide/{topic} |
| materials_sync | 默认增量。full=true 全量读图，disk_only=true 仅盘点磁盘。两种选项互斥 |
| materials_search | 路径、用途、直接参数和端口检索，空查询列出全部，支持 start 与 limit |
| materials_inspect | 传准确资产名或包路径，view 可选 summary、ports、parameters、dependencies、graph、performance |
| materials_history | 查看当前工作区与分支最近的同步记录，最多保留 100 条 |

## 如何维护

1. 查询、详情和历史调用前均对 Plugins/GameMaterials/Content/SDCMaterials 下 MaterialFunction 与 Material 两个目录的 .uasset 计算 SHA-256。新增、修改或移除后，更新变化项与索引范围内的传递调用者。重命名表现为旧路径移除和新路径新增。每次都要扫描文件内容，未变化时跳过编辑器导出。这里没有常驻监视器。
2. 获取完整实图需要同一工程的 UE 编辑器、NxUEAgent、UE Python 和 VibeUE MaterialNodeService。项目专用批量导出使用固定的 [ue_export.py](plugins/nextgame-materials/ue_export.py)，经 NxUE 检查项目路径和未保存包，读取图、包依赖、原生静态参数与编辑器编译统计。不会保存或修改 UE 资产。分支切换或外部同步资产后应先确认 UE 已重载当前文件。
3. 断开连接时，未变化项保留上次快照，变化项标为 pending，下次查询重试。查看 warning、errors、observed 和 purpose_source。历史用途仅在缺少实图描述时作为参考，新增资产若无描述会显示 unknown。未保存的改动不触发磁盘变化检测。手动编辑后先保存。智能体生产后按 workflow 调用同步，宿主没有调用工具时不会自行运行。
4. [规范目录](plugins/nextgame-materials/guides) 由团队维护，动态数据写入用户主目录 .nextgame-materials/cache 下按项目根和 Git 分支隔离的 SQLite 库，脱离 Git 时按工程路径区分。可用 `python -B .\plugins\nextgame-materials\library.py --bind D:\Other\client --project other` 绑定另一个工作区，工具参数传 project=other。绑定同名别名会更新本机路径。
5. 变更外部 .ush、纹理、引擎或画质后使用 full=true。统计来自当前编辑器默认材质，不推断全变体、平台或帧耗时。端口类型和图连接以导出能力为限，数字预览可能被连线替代；反向引用集不含库外实例。未接入编辑器时可使用静态规范和本地已知数据。
6. 更新代码或规范后重新分发整个目录。Codex 加载的是已安装副本，更新时先移除旧插件 `codex plugin remove nextgame-materials@nextgame-ta`，再用原来的安装命令。卸载插件不会移除用户的知识库。旧版 nextgame-materials Skill 不再需要。

协议参考 [OpenAI 插件打包](https://developers.openai.com/plugins/build/plugins)、[本地 MCP 启动方式](https://developers.openai.com/plugins/deploy/desktop-only) 和 [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk)。
