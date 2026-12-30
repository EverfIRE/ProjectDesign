# 络简 MCP

让本机的 Codex 或其他 MCP 客户端直接读取、预演和保存络简服务器工程。服务通过标准输入输出运行，沿用服务器的会话、权限、编辑署名、版本校验和协作广播。安装版已包含依赖，需要 Node.js 22.13 以上，推荐 Node.js 24。

## Markdown 资料

连接支持 Markdown 资料的络简服务后，页面中引用的本地 .md 会出现在项目资料中。点击引用和资料卡打开同一页面，沿用项目和页面权限。再次引用相同原件会保留已有编辑。同名内容不同或已归档时保留路径，先在资料库核对。旧版服务仍按原方式生成说明页。可通过 import.markdown 的 asResource 和 targetPageId 参数导入并插入页面引用。项目目录和命名规则仍适用。

## 本地说明文件

在页面的 Markdown 内容里写 `Plugins/GameMaterials/说明.md` 或 `[数据](Plugins/GameMaterials/Data.json)`。使用 Keeper 会话钩子确认的项目目录，或由客户端启动环境指定 `LUOJIAN_CONTEXT_ROOT`。工具传入的 `codexRoot` 只选择配置。没有项目目录时，仅可读取已配置的 `fileRoot` 顶层文件。远程服务不能访问用户磁盘。

`preview_changes` 在服务器上预演正文和说明页，`localReferences` 列出文件及处理结果。Markdown 生成可阅读的说明页，JSON、CSV、XML 等显示原文。层级受限时尝试当前目录的同级页。PDF、图片、Office 文件等只在 `apply_changes` 上传到本工程并建立引用页。附件和正文分开提交，如果正文最终被拒绝，请核对项目资料中的附件后再重试。文件变化需重新预演，已有来源页不会被自动覆盖。

每次最多处理 24 个候选文件、合计 32 MiB。文本每份最多 256 KiB 和 9 万字符，合计 512 KiB。无法处理、疑似敏感、源码、通配符、符号链接、硬链接和目录外文件均不自动上传。不会递归导入引用页里的文件；预演前请自行确认内容可共享，特别是无法检查内部内容的二进制文件。

## 安装

团队内网用户在 Codex 桌面端打开「插件 → 添加 → 添加插件市场」，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支选择 `main`。需要仓库读取权限。已添加 AiToolSet 的用户刷新市场即可。请在同一市场安装或更新络简 MCP 和 Project Design Keeper，完成后新建任务。

使用 GitHub 的 ProjectDesign 市场时，按下列步骤操作。已添加市场的用户可先更新目录。

```powershell
codex plugin marketplace upgrade project-design
```

首次使用该市场时运行以下命令。

```powershell
codex plugin marketplace add EverfIRE/ProjectDesign --ref main
```

重启 Codex，在插件目录选择 **ProjectDesign** 并安装 **络简 MCP**。也可以用 CLI 安装。

```powershell
codex plugin add luojian-mcp@project-design
```

安装后可直接新建任务并使用 `@luojian-mcp` 或 `$edit-luojian-project`。可先请 AI “列出我有权限的服务器工程首页内容和当前修订，先不修改”。

其他 MCP 客户端可将仓库安装目录下的入口注册为 stdio 服务。把示例路径换成本机绝对路径。

```json
{
  "mcpServers": {
    "luojian": {
      "command": "node",
      "args": ["D:/UeProject/ProjectDesign/plugins/luojian-mcp/dist/server.cjs"]
    }
  }
}
```

## 项目写入规范

起草前用 `read_project` 的 `rules` 视图完整读取当前项目规范。加入工程、规划页面与预演也会返回可见规范。项目对内容的要求优先于模板、历史写法和默认建议。逐条对照原稿和预演中的 `editingGuide.review` 后，再用同一请求提交。修订、内容或规范改变时重新预演。规范无法兼顾时保留原文并报告冲突。规范不授予任何额外权限。

## 默认连接和后台同步

新安装默认连接 `https://127.0.0.1:3210`，无需创建配置文件。请先启动本机络简服务。使用自定义端口或其他服务器时，可在 Keeper 设置中修改。已有的明确配置继续生效。用 `connection` 查看当前地址、工程编号、配置范围和后台同步开关，用 `workspace` 核实目标。没有工程编号时，先确认要加入的工程。不会根据唯一可见工程或同名目录代选。

配合 Project Design Keeper 1.6.4 使用时，后台同步默认开启。页面 Markdown 写入会修复 AI 双重转义的换行，避免把 `\n` 显示为普通字符。正常格式化代码块中的字面量转义保持不变。首次使用请在 Codex 中检查并信任 Keeper 的三个 [插件 Hook](https://developers.openai.com/plugins/build/plugins)。成功以编辑身份加入工程后，未绑定的开发目录会自动关联研发页和共享跟踪表。已有绑定、明确解绑和只读权限都会受到尊重。普通进展可以静默同步。Easy 模式默认关闭，本地知识包仍需确认，决策、验收和更正也保留复核。

在 Codex 中说“打开 Keeper 设置”，在本机浏览器的「络简连接与后台同步」选择范围。要切回本机，点击「使用本机络简」，确认端口后点击「保存此范围」。要连接其他服务器，勾选「单独指定络简连接」，填写 HTTPS 根地址和可选工程编号，点击「保存此范围」。也可以只更改后台开关。新配置在下次调用生效。切换后先核对 `connection` 并重新加入工程。

| 想要的效果 | 设置范围 |
| --- | --- |
| 给所有项目换一个默认地址 | 本机默认 |
| 指定当前 Git 工作树或独立开发目录使用的工程 | 当前 Codex 项目 |
| 在同一项目的另一个会话里使用不同工程或暂停同步 | 仅当前会话 |
| 取消单独配置 | 选择对应范围，点击「恢复继承」 |

连接和开关分别按会话、项目、本机默认的顺序查找。服务器和工程编号一起切换，留空编号表示手动选择。单独指定的连接会隔离研发绑定、待发队列和回执。暂停后台同步会保留已有记录。恢复继承后可以继续使用原绑定。独立配置保存在用户目录的 `~/.config/luojian-mcp/profiles`，不会写入代码仓库。会话按 Codex 标识匹配，恢复同一会话仍有效。Hook 只缓存本地工作目录和时间，不保存对话内容，超过 90 天未使用的目录映射会清理。

Codex 未运行提示 Hook 时，调用 `open_settings` 或 `get_settings` 可传当前项目的绝对路径 `root`。络简工具也支持在每次调用中传相同的 `codexRoot`。客户端不提供会话标识时，面板会停用会话选项。单独安装 MCP 的用户也可沿用下方配置文件和环境变量。

## 其他服务器的手动配置

使用 Node.js 24 和络简 1.24.4 或更高版本。最小配置只需填写服务器地址，也可直接设置环境变量 `LUOJIAN_URL`。

```json
{ "url": "http://192.168.1.20" }
```

替换为实际内网地址。已开启同子网直连时，HTTP 入口只用于发现原 IP 的 HTTPS 端口。也可直接填写 HTTPS 地址，如 `https://192.168.1.20:3210`。首次接入请在可信内网进行。MCP 下载并核对服务端的公开 CA，按地址保存在当前用户的 `~/.config/luojian-mcp/known-servers`，仅在 MCP 进程中使用。首次按地址接入依赖当时的网络可信，后续签发者变化时会停止连接。

管理员可以从“局域网接入”复制带指纹的 MCP 连接地址。在不确定网络是否可信或首次就有密码、会话的情况下，使用这个地址配对，或将 SHA-256 指纹填入 `caFingerprint`（环境变量 `LUOJIAN_CA_FINGERPRINT`）。不要在未核实新签发者时替换已保存的证书。配对只验证服务器，访问私有工程仍需要授权。

调用 `workspace` 查找工程，`join_project` 加入后可用 `save_file` 下载附件、完整 ZIP、JSON、Markdown、电子表格或截图。下载保存至 `connection` 返回的 `downloadRoot`。默认是当前用户的 `Downloads/Luojian`，已有 `fileRoot` 时沿用该目录。默认下载目录不会被用作上传来源。

## 在浏览器确认工程授权

没有预设密码、会话或 WPS 身份时，调用 `join_project` 加入受保护工程，会打开配对服务器的 HTTPS 授权页。检查服务器、工程、账号和角色，在浏览器中完成登录并确认。支持浏览器授权的服务端会把这次授权绑定到本机 MCP。开放工程和免密阅读沿用原有加入方式。

- 无图形环境可设置 `LUOJIAN_MCP_BROWSER=manual`。如果工具返回 `MCP_LOGIN_PENDING`，打开返回的 `loginUrl`，在 5 分钟内完成授权，然后在同一个 MCP 进程再次调用 `join_project`。只在自己的浏览器打开该地址。无需向 AI 提供密码、Cookie 或登录凭据。
- 授权按系统用户、HTTPS 来源、证书信任配置、工程和请求角色隔离，保存在 `~/.config/luojian-mcp/grants`。Windows 使用当前用户的 DPAPI，其他系统仅允许当前用户访问。授权文件不含密码、网页 Cookie 或临时会话。切换同一角色使用的 WPS 账号前，先调用 `logout_project`。
- 调用 `logout_project` 并传入 `projectId`，可撤销当前配置对应的授权并清除进程内会话。若服务器不可用，请恢复连接后再次撤销，或由服务管理员撤销。此操作不会改写显式配置的密码或会话。仅删除本机文件无法撤销服务器上的授权。
- 服务重启后读取可自动恢复一次。写入结果不明时，重新加入并核查工程修订和具体内容，避免重复提交。账号被移除、权限降级或本机授权被撤销后，需要重新授权。

## 使用本机络简昵称署名

普通项目默认使用运行 MCP 的电脑登录名。若在络简网页中使用了自定义昵称，点击侧栏中的昵称，选择「导出 MCP 署名」。使用 MCP 安装目录中的 `dist/server.cjs` 导入，替换下面两个路径。

```sh
node "/path/to/luojian-mcp/dist/server.cjs" --import-nickname "/path/to/luojian-mcp-nickname.json"
```

导入只保存昵称。重启 MCP 后重新加入工程，即可用该昵称署名。修改网页昵称后重新导出并导入。如果网页没有导出按钮，可在本机配置中填写与网页一致的 `nickname`，或设置 `LUOJIAN_NICKNAME`。显式配置的个人昵称优先于导入的本机昵称。

WPS 项目使用服务器确认的 WPS 账号名。使用现有工程会话时，署名沿用该会话在服务器上的昵称。普通项目无法取得个人昵称时仍可读取，编辑会提示设置署名。

## 本机配置

将 UTF-8 JSON 放在当前用户的 `~/.config/luojian-mcp/config.json`，Windows 下为 `%USERPROFILE%\.config\luojian-mcp\config.json`。把这个文件放在仓库和交换目录之外，仅允许本人访问。不要把密码、会话值或配置文件发给 AI。修改后重启 MCP 进程或新开 Codex 任务。

```json
{
  "url": "https://127.0.0.1:3210",
  "projectId": "P0123456789AB",
  "nickname": "设计组助手",
  "role": "editor",
  "password": "在本机填写此工程的编辑密码",
  "fileRoot": "D:/LuojianExchange"
}
```

- 将地址、工程编号、署名和凭据换成自己的。使用带密码或会话的配置前，先完成地址配对。旧服务器可用 `caFile` 指定经核实的公开证书，和指纹配对二选一。不要关闭证书验证。
- `projectId` 从项目链接或工作空间获取。密码和项目会话必须绑定单个工程。已绑定时只能加入该工程，以及本进程自己创建、打开示例或恢复的工程。工作空间列表仍由服务器提供。新建、导入、示例属于工作空间操作。
- `fileRoot` 可选。先创建一个专用空目录，按需放入待上传文件。仅支持该目录下的普通文件名，禁止子目录、链接、覆盖写入。未设置时仍能编辑内容和下载文件。
- 未在设置页指定连接时沿用已有本机配置。可用 `LUOJIAN_CONFIG` 指定独立配置文件。也可完全通过环境变量配置，须同时设置 `LUOJIAN_URL`，字段按大写下划线映射，如 `LUOJIAN_PROJECT_ID`、`LUOJIAN_SESSION_TOKEN`、`LUOJIAN_FILE_ROOT`。优先级依次为指定文件、环境变量、默认文件。不同来源不会合并。旧配置如果保存了凭据或文件目录但未写地址，保留原有的 `https://localhost:3210` 授权范围。更换服务器或工程时不会复制旧密码、票据或文件交换目录。

| 访问方式 | 本机配置 |
| --- | --- |
| 工程密码 | `projectId`、`password`，阅读密码另设 `role` 为 `reader` |
| 开放或免密预览 | 去掉 `password`，省略角色时遵循服务器默认值。免密预览项目需要编辑时，设置 `role` 为 `editor` 后在浏览器授权 |
| 现有合法工程会话 | `projectId` 与 `sessionToken`，去掉 `password`。服务器对每次请求验权，角色显示为 `server-checked`，过期后需更新凭据 |
| WPS 工程 | `wpsIdentity` 可省略。默认在浏览器完成本机授权。工程成员及用户组由服务管理员配置。额外的云文件授权仍需有效的网页身份 |
| 仅允许读取 | `role` 设为 `reader`。本地禁止编辑和管理，仍可导出有权读取的资料 |
| 新建、恢复或更换密码 | 将新密码预置到 `newPassword`、`newReaderPassword`。工具参数显式选 `setEditorPassword: true` 和可选的 `readerPasswordMode: "set"`。清空阅读密码用 `"clear"`。换密后更新本机加入凭据 |
| 服务器示例 | `demoKey` 使用本人的 64 位十六进制私有示例密钥，同一密钥对应同一示例 |

MCP 使用普通项目会话，可执行该会话获准的敏感修改。仅将其连接到受信任的客户端。管理操作需具备相应权限。服务器原有的受限远程 OAuth MCP 授权继续独立生效。这个插件不访问浏览器工程副本、服务器数据目录或服务器全局管理密钥。

## 编辑流程

1. 调用 `connection` 确认目标服务和配置方式，`workspace` 查看工作空间。`join_project` 提交 `{"projectId":"P0123456789AB"}`，记录当前角色和 revision。新建、恢复、改权限后直接使用返回的会话。
2. 用 `read_project` 查看 overview、layout、search、page、resource 或 document。页面的共享内容按 resourceId 读取。大响应按 `nextOffset` 续读，使用原 `revision` 作为 `atRevision`。`pointer` 可以只取某个字段，例如 `/resource/board/elements/0`。
3. `catalog` 列出服务端当前支持的命令、操作和限制。`{"name":"page.create"}` 查询一项参数。大字段按 `expandWithPointer` 展开，在 `section: "schema"` 下按名称解析定义。`section: "openapi"` 查看具体接口。
4. 用 `plan_page` 定位要维护的页面。将结果中的 `projectId`、`expectedRevision`、`action`、`args` 和本次编辑的 `requestId` 交给 `preview_changes`。检查预演后给 `apply_changes` 发送同一份输入。再次读取页面，核对修订和内容。

### 按项目规则组织页面

例如，用下面的参数调用只读工具 `plan_page`。第一次会生成创建计划，以后沿用页面和正文块的 ID。返回 `outcome: unchanged` 时跳过提交。

```json
{
  "projectId": "P0123456789AB",
  "title": "设计参考",
  "summary": "整理镜头和素材",
  "blockId": "camera",
  "markdown": "镜头采用固定视角。"
}
```

项目的 `AI_RULES.json` 优先。工具从当前修订读取允许的顶层、目录、前缀、层级和摘要要求。按真实父子关系复用目录，只补齐目标路径缺少的层级。项目指定多条可选路径时，可用 `parentId` 指定已有上级，或用 `directory: ["设计", "方案"]` 选择路径。按规范原文起草和复核，不会执行脚本或扩大权限。

无对应规则时，新正文页默认归入「项目文档」，智能表格和电子表格页归入「表格」，白板页归入「白板」。传 `parentId: null` 可明确选择顶层。已有页面保留原位置、手写区及未指定的摘要。优先传已有 `pageId`，省略时按标题和指定范围查找。专用页按 `resourceId` 或唯一同名且同类型的资料复用原件。多个候选、已归档或规则冲突时先核对原件。

批量编辑可用 `project.batch` 和 `args.steps`，或用 `ops` 提交原子操作。也可将 `{"action":"…","args":{}}` 或 `{"ops":[…]}` 存为交换目录内 JSON，用工具参数 `file` 代替内联内容，工程编号、修订和请求 ID 仍由调用方传入。预演可指定 `inspect`，例如 `/project/pages/0/title`。

直接提交底层操作会保留调用方指定的结构。工具在提交前检查整批结果中的同级重名页、同名资料和图表，以及常见备份和版本后缀。遇到 `EXISTING_TARGET` 请按返回的候选 ID 更新。导入预演带有 `blocked` 时只能核对内容，不能提交重复导入。确实需要保留独立副本时，使用项目允许的复制操作并指定新 ID。工具不会自动清理历史文件。

上传同名附件时，工具核对长度和 SHA-256，相同则返回已有附件。内容不同或无法核实会返回 `EXISTING_ASSET`。核对共享引用和修订后，用 `replace_asset` 替换原件。

每次新编辑生成唯一 requestId。同一会话发生传输异常时先查实际状态，仅对完全相同的内容复用原 ID。遇到 409 要重读并合并差异，遇到 401 或 403 要检查会话和成员权限。工具不会自动提高修订、重发修改或切换身份。

### 读取和下载 Markdown

在支持 Markdown 导出的服务器上，`read_project` 使用 `"view":"markdown"`，`save_file` 使用 `"kind":"markdown"`。两者都通过 `scope` 选择范围。

| 范围 | `scope` | `id` |
| --- | --- | --- |
| 页面 | `page`（默认） | 页面 ID |
| 共享资料 | `resource` | 资料 ID |
| 图表 | `document` | 图表 ID |
| 整个工程，含归档页面 | `project` | 省略，只传工程编号 `projectId` |

读取单页时可省略 `scope`。下面的 `read_project` 示例返回 `text`、`projectId` 和服务器提供的数字修订号 `revision`。

```json
{"projectId":"P0123456789AB","view":"markdown","id":"reference_page"}
```

下载时将 `atRevision` 换成刚读到的修订号。下面的 `save_file` 示例保存该修订的完整工程 Markdown，返回路径、字节数、SHA-256 和修订号。文件名不能包含路径，已有文件不会被覆盖。

```json
{"projectId":"P0123456789AB","kind":"markdown","scope":"project","file":"设计工程.md","atRevision":12}
```

大响应可指定 `pointer: "/text"`，在同一会话保持范围和参数一致，将 `nextOffset` 传给下一次的 `offset`，并传入首次读取的 `atRevision`。依次拼接 `jsonChunk` 后再解析一次 JSON。遇到 `STALE_REVISION` 时丢弃旧分段，从头读取。旧服务器只提供单页导出且未返回修订号时，可省略 `atRevision` 读取或下载单页，无法校验版本。

导入请先通过 `catalog` 查看 `import.markdown`，使用 `preview_changes` 预演后再提交。导出文件的结构化注释可能含隐藏字段，分享前请检查。迁移附件原件请用完整 ZIP。

### 白板与媒体

支持 `boards/query` 的服务器可通过 `evaluate` 按对象读取白板。先从 `catalog` 的 OpenAPI 核对服务能力和 `BoardQuery` 参数。旧服务可用 `read_project` 读取白板资料。

```json
{"projectId":"工程编号","service":"boards/query","body":{"pageId":"ref_page","connectedTo":"ref","direction":"out","depth":2,"format":"summary"}}
```

`body` 中用 `pageId` 或 `resourceId` 选择白板。用 `elementId` 读取单个完整对象，`frameId` 读取分组，`tags` 筛选标签，`connectedTo` 读取节点、连线和跳数。`format:"tags"` 统计标签，`kinds:["frame"]` 列出分组。按对象翻页时，将 `nextOffset` 填到 `body.offset`，首批修订填到 `body.expectedRevision`。遇到 `jsonChunk` 时先用工具外层的 `offset` 和 `atRevision` 拼齐本批 JSON，再按内层的 `nextOffset` 翻页。

新建白板时，把下面两项作为同一批 `ops` 提交，填写实际工程编号、当前修订和唯一请求 ID。将示例时间替换为当前 ISO 时间。服务端自动写入最后修改人。

```json
{
  "projectId": "P0123456789AB",
  "expectedRevision": 14,
  "requestId": "ref-board-001",
  "ops": [
    {
      "kind": "resource:add",
      "resource": { "id": "refs", "name": "参考", "type": "visualBoard", "board": { "version": 1, "elements": [] } }
    },
    {
      "kind": "page:add",
      "page": {
        "id": "ref_page", "title": "参考", "kind": "board", "resourceId": "refs",
        "createdAt": "2026-12-14T00:00:00.000Z", "updatedAt": "2026-12-14T00:00:00.000Z"
      }
    }
  ]
}
```

用 `upload_asset` 上传图片、GIF 或视频，取得 `asset.id`、`asset.mime`。编辑大型白板时只提交变更的完整元素。下面示例中两处修订须相同，附件 ID 替换成实际值。

```json
{
  "projectId": "P0123456789AB",
  "expectedRevision": 15,
  "requestId": "ref-gif-001",
  "ops": [{
    "kind": "resource:board-edit",
    "resourceId": "refs",
    "expectedRevision": 15,
    "remove": [],
    "upsert": [{
      "id": "shot_1", "kind": "media", "x": 0, "y": 0, "w": 480, "h": 270,
      "assetId": "a_00000000000000000000000000000000", "mime": "image/gif", "name": "shot.gif"
    }]
  }]
}
```

增量操作单独提交。可选 `order` 必须覆盖全部剩余元素。络简 1.22.0 的服务目录列出 62 个高层命令和 31 个原子操作，另支持该白板增量操作。其他版本以实际接口和预演结果为准。

## 工具范围

| 任务 | 工具 |
| --- | --- |
| 连接、确认权限、打开示例 | `connection`、`workspace`、`join_project`、`logout_project`、`open_example` |
| 查询、批量编辑、撤销重做和回收站 | `catalog`、`read_project`、`preview_changes`、`apply_changes`，含首页、块、共享资料、图表、代码、白板、电子表格和智能表格 |
| 附件、脑图、电子表格、Markdown、截图、ZIP | `upload_asset`、`replace_asset`、`cleanup_assets`、`parse_file`、`save_file` |
| 工程生命周期及策略 | `create_project`、`set_access`、`delete_project`、`prepare_import`、`import_status`、`commit_import`、`discard_import` |
| 表单发布、预览和填写 | `form_status`、`publish_form`、`read_form`、`submit_form` |
| 扩展、授权、公式和布局、自动化、WPS | `extension_type`、`query_service`、`evaluate`、`update_service`、`revoke_grant`、`edit_with_reminders` |

预演仅用于内容命令和原子操作。附件换版、访问设置、删除、表单发布、脚本、通知等使用各自的接口保护。修改访问设置会使旧会话失效。完整 ZIP 恢复创建新编号，先预检再提交。导入票据和新会话只保存在 MCP 进程内。已授权的 WPS 联系人提醒通过专用协作连接提交，要求 WPS 登录、新修订和原始表格旧值。截图、企业目录、云资料及按钮取决于服务器配置和外部授权。
