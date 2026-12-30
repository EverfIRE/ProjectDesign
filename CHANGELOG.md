# Changelog

## luojian-mcp 1.2.6 与 project-design-keeper 1.6.4

- 支持从络简服务器按对象、标签、分组或连线查询白板。
- Keeper 可以自动识别络简 MCP 1.2.6 的安装包。

## [luojian-mcp 1.2.5](docs/releases/luojian-mcp-1.2.5.md) 与 [project-design-keeper 1.6.3](docs/releases/project-design-keeper-1.6.3.md)

- 起草时优先读取完整项目规范，提交前核对本批预演。提供独立规则视图。
- Keeper 在线研发上下文提供项目规范，写入前检查预演与起草时的项目规范是否一致。

## [luojian-mcp 1.2.4](docs/releases/luojian-mcp-1.2.4.md) 与 [project-design-keeper 1.6.2](docs/releases/project-design-keeper-1.6.2.md)

- 络简支持 Markdown 资料时，本地 Markdown 引用会关联项目资料库。相同原件复用资料页，同名冲突保留原始路径。
- Keeper 根据服务能力将 Markdown 证据关联至资料页。旧服务继续使用说明页。

## [luojian-mcp 1.2.3](docs/releases/luojian-mcp-1.2.3.md) 与 [project-design-keeper 1.6.1](docs/releases/project-design-keeper-1.6.1.md)

- 本地 MCP 预演页面时识别项目说明文件，创建或复用受规则约束的来源页。确认写入时上传支持的附件。
- Keeper 在签名与回读校验前生成证据链接，保留任务表中的原始依据。安装时请一同更新两个插件。

## [project-design-keeper 1.6.0](docs/releases/project-design-keeper-1.6.0.md)

- 优先识别工程现有任务智能表格，支持声明列映射、唯一键、状态和知识归属。兼容的周表只建立本地绑定，未指定任务结构的项目沿用默认模板。
- 按实际署名和 ISO 周次更新原行，保留原有记录。知识页回链到任务表并标明原行，父目录的摘要与子页面在同一批次维护。
- 后台同步检测共享引用冲突，写后核对任务行、知识关联与页面内容。未能核实时保留待发记录。报告分别列出精确日期的进展和未定日的历史依据。

## luojian-mcp 1.2.2 与 project-design-keeper 1.5.2

- 页面 Markdown 写入会修复 AI 双重转义的换行，避免二级页面显示字面量 `\n`。正常格式化代码块中的字面量转义保持不变。
- `plan_page`、批量页面写入、正文块更新和 Markdown 导入共用同一修复逻辑，并增加回归测试。

## luojian-mcp 1.2.1 与 project-design-keeper 1.5.1

- 未指定连接时，两个插件都使用本机络简的默认地址 `https://127.0.0.1:3210`。已有的本机、项目和会话配置保持不变。
- Keeper 设置新增「使用本机络简」。选择范围后可一键填入本机地址，按需修改端口并保存。
- 在本机服务尚未启动时也可查看默认连接。首次访问本机服务时核对并缓存络简证书。

## [luojian-mcp 1.2.0](docs/releases/luojian-mcp-1.2.0.md) 与 [project-design-keeper 1.5.0](docs/releases/project-design-keeper-1.5.0.md)

- 新安装默认使用 `https://projectdoc.duckdns.org`。在「打开 Keeper 设置」中可调整连接、工程编号和后台同步开关。会话设置优先于 Codex 项目和本机默认值，各项均可恢复继承。
- Keeper 后台同步默认开启。用户信任插件 Hook 并以编辑身份加入指定工程后，可自动绑定未关联的开发目录。Easy 模式和本地知识包的确认策略保持独立。
- 共享 MCP 进程按会话隔离连接和证书。不同目标分别保留研发绑定、待发队列及回执。切换后重新核对目标和编辑身份。

## luojian-mcp 1.1.0

- 新增只读工具 `plan_page`，根据项目的目录、前缀、层级和摘要要求生成写入计划，复用原页面、正文块与共享资料。
- 预演和提交时检查同级重名、常见副本及重复导入。同名同内容的附件可以直接复用。详见[版本说明](docs/releases/luojian-mcp-1.1.0.md)。

## project-design-keeper 1.4.0

- 按络简项目规则组织研发页和共享跟踪表，在不同工作目录中复用已有模板，避免重复提交相同的日常进展。
- 本地受管记录按清单中的归属更新，支持用 `writePolicy.modulePaths` 限定新模块路径。详见[版本说明](docs/releases/project-design-keeper-1.4.0.md)。

## project-design-keeper 1.3.0

- Easy 模式下，以编辑身份加入络简工程后自动绑定当前未绑定目录。已有绑定优先，解绑后不会自动重绑。
- 本人的决定、验收和更正可以静默记录。敏感内容及修改他人记录仍需复核。关闭 Easy 会暂停自动绑定目录的写入。详见[使用说明](docs/releases/project-design-keeper-1.3.0.md)。

## project-design-keeper 1.2.1

- Windows 上读取正在清理的缓存临时文件时，对短暂拒绝访问进行有限重试。保留身份和链接校验，不重试写入。详见[版本说明](docs/releases/project-design-keeper-1.2.1.md)。

## luojian-mcp 1.0.4

- 受保护工程支持在浏览器登录并授权本机 MCP。重启客户端后可复用有效授权，切换账号前可通过 `logout_project` 撤销。
- 读取遇到会话失效时可恢复一次，写入结果不明时须先核对修订。项目概览可返回服务端的编辑指引。详见[版本说明](docs/releases/luojian-mcp-1.0.4.md)。

## project-design-keeper 1.2.0

- 新增按功能维护的络简文档与关联任务、开发记录、交付成果。支持日期、任务和成员筛选，以及实现摘要前后对照。
- 新增 Codex Skill 和 Hooks 协同记录。首次绑定需本人确认，普通进展支持自动提交和断线重试，重要事项保留浏览器审核。详见[使用指南](docs/releases/project-design-keeper-1.2.0.md)。
- 修复 macOS APFS 暂存普通文件时触发的目录身份误判，保留目录替换及意外变动检查。

## luojian-mcp 1.0.3

- `read_project` 和 `save_file` 支持工程、页面、资料和图表的 Markdown。原有按页面 ID 读取的调用方式继续有效。
- 从 Markdown 响应读取工程 ID 和数字修订号，修复指定正确修订仍报冲突的问题。续读和下载可用 `atRevision` 校验，校验失败会清理未完成的下载。

## luojian-mcp 1.0.2

- 普通项目默认使用本机电脑登录名署名，也可导入网页中保存的络简昵称。无法取得个人昵称时，编辑会提示设置署名。
- 继续使用服务器确认的 WPS 或现有工程会话身份。

## luojian-mcp 1.0.1

- Discover the HTTPS port from a Luojian LAN address and pair with the server's public CA using an administrator-provided fingerprint or first use on a trusted LAN.
- Allow authorized downloads without configuring an upload directory. Downloads default to `Downloads/Luojian` under the current user's home directory.

## luojian-mcp 1.0.0

- Added a local stdio MCP and the `edit-luojian-project` skill for 络简 server projects.
- Exposed runtime action and operation discovery, versioned previews and writes, whiteboard deltas, media, smart forms, project access and ZIP migration.
- Added cross-platform installation tests and optional integration tests against an isolated Luojian server.

## Unreleased

- Migrated ProjectDesign to a two-plugin monorepo with hand-maintained trees under `sources/*` and deterministic installable releases under `plugins/*`.
- Added the `project-design` marketplace catalog, independent Keeper/physics CI gates, and a repository distribution gate shared by both plugins.

## physics-simulation-superpowers 0.1.0

- Adds 25 skills spanning real-time physics development, research, evidence analysis, experiment design, and paper reproduction.
- Prioritizes Unreal Engine / Chaos in physics tasks 17–23 while keeping other engines concise unless their physics systems are unusually strong.
- Publishes the deterministic installable tree at `plugins/physics-simulation-superpowers/`; the ZIP and `SHA256SUMS.txt` are generated only as GitHub Release assets.

## 1.0.1

- Uses `ProjectDesignKeeper` as the plugin and marketplace display name so the installed plugin can be mentioned as `@ProjectDesignKeeper`.
- Keeps `project-design-keeper` as the stable plugin identifier and component namespace.

## 1.0.0

- Initial public Codex marketplace release.
- Includes the `$distill-project-design` skill and local Project Design Keeper MCP server.
- Separates the installable plugin package from the complete TypeScript source tree.
