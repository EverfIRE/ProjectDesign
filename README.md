# AiToolSet 私有插件市场

AiToolSet 是面向团队的 GitLab 插件市场，可在支持 Git 市场的 ChatGPT 桌面端和 Codex 中安装以下插件。访问和更新仓库需要 GitLab 权限。

| 插件 | 版本 | 功能 |
| --- | --- | --- |
| ProjectDesignKeeper (`project-design-keeper`) | 1.6.1 | 维护项目设计知识库，复用络简任务表，将研发记录引用的本地说明文件关联到知识页。 |
| 络简 MCP (`luojian-mcp`) | 1.2.3 | 在当前用户权限内读取和编辑络简工程，预演 Markdown 页面中的本地文件引用。 |
| NextGame 材质助手 (`nextgame-materials`) | 1.3.0 | 查询材质规范、图和依赖，显式同步已保存的项目材质。 |

## 独立工具

[Forma 3D · 形览 1.8.0](othertools/Forma3DApp/README.md) 用于在 Windows x64 上预览 3D 模型。下载完整的 [`Forma3DApp`](othertools/Forma3DApp/) 目录后，可直接运行 `App\Forma3D.exe`，也可使用目录内的安装脚本。[开发源码](othertools/Forma3DSource/)与 [独立工具发布约定](othertools/AGENTS.md) 随仓库提供。

## 安装

连接公司内网并确认有仓库读取权限。在桌面端打开 **插件 → 添加 → 添加插件市场**，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`。如需指定分支，选择 `main`。添加一次后即可在 **AiToolSet** 中按需安装插件。

也可以在已配置公司 GitLab 凭据的终端执行以下命令。

```powershell
codex plugin marketplace add https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git --ref main
```

重新打开 ChatGPT 桌面端或 Codex，在插件目录（Plugins Directory）选择 **AiToolSet**，然后安装所需插件。也可以通过 Codex CLI 安装：

```powershell
codex plugin add project-design-keeper@aitoolset
codex plugin add luojian-mcp@aitoolset
codex plugin add nextgame-materials@aitoolset
```

在新任务中使用 `@ProjectDesignKeeper`（插件 ID 为 `project-design-keeper`）、`@luojian-mcp` 或 `@nextgame-materials`。如已安装同名插件，请在插件目录确认来源为 AiToolSet。

更新市场目录：

```powershell
codex plugin marketplace upgrade aitoolset
```

Keeper 独立运行需要 Node.js 20 或更高版本。使用络简 MCP 或 Keeper 研发记录联动需要 Node.js 22.13 或更高版本，建议使用 Node.js 24。请从 AiToolSet 同时更新两个插件，在新任务中核对 Keeper 的三个 Hooks。新安装默认连接 `https://127.0.0.1:3210`，可在 Keeper 设置中调整本机默认、当前 Codex 项目或当前会话的连接与后台同步。按[络简配置说明](plugins/luojian-mcp/README.md#其他服务器的手动配置)设置本机服务器，受保护工程由本人完成[浏览器授权](plugins/luojian-mcp/README.md#在浏览器确认工程授权)。请勿提交个人凭据。

**已开启 Easy 的用户请注意**，后台同步开关与本地知识包 Easy 模式分开。以编辑身份成功加入络简工程后，Keeper 可自动绑定当前未绑定的目录，并同步本人已明确的决定、验收和更正。已有绑定优先。敏感内容和他人记录仍需复核。详见 [Keeper 与络简联动说明](plugins/luojian-mcp/README.md#默认连接和后台同步)。

NextGame 材质助手需要 Python 3.11+、独立运行目录中的 `mcp==1.30.0` 和本机可信工程绑定。已有绑定可复用，首次使用见[运行环境与绑定](plugins/nextgame-materials/README.md)。查询可离线使用，显式读图需要同工程 UE、NxUEAgent、UE Python 和 VibeUE。

## 来源及维护

ProjectDesignKeeper 和络简 MCP 由 EverfIRE 在 GitHub 的 [ProjectDesign](https://github.com/EverfIRE/ProjectDesign) 发布。首次迁入 GitLab 的版本为 Keeper [1.1.1](https://github.com/EverfIRE/ProjectDesign/commit/2117c4cbc4f94cb8e6c93721c4ea8a616bbf3f02) 和络简 MCP [1.0.3](https://github.com/EverfIRE/ProjectDesign/commit/10e9f40df45df088712f3ad1d914f13316fc8d95)。

Keeper 1.6.1 与络简 MCP 1.2.3 同步自 GitHub 提交 [ed5f3a3](https://github.com/EverfIRE/ProjectDesign/commit/ed5f3a3f9741a309d0e79c6536ff2884a59db610)。Keeper 可将进展记录中明确引用的文本说明文件关联到络简知识页，写入后回读核对。上传 PDF、Office 文档或图片时，先用络简 MCP 的 `preview_changes` 核对 `localReferences`，再应用同一请求。详见 [Keeper 1.6.1](docs/releases/project-design-keeper-1.6.1.md) 和 [络简 MCP 1.2.3](docs/releases/luojian-mcp-1.2.3.md)。

Keeper 1.6.0 和络简 MCP 1.2.2 同步自 GitHub 提交 [318f8a8](https://github.com/EverfIRE/ProjectDesign/commit/318f8a8ebc2b009d1857e1d81b0002f42e30392b)。Keeper 在标准周表中按署名、ISO 周次和任务 ID 更新原行，同步知识页回链和父目录摘要，写入后回读核对。遇到目录或共享引用冲突时，记录留在本地待发队列。没有自定义任务结构的项目沿用默认模板。详见 [1.6.0 版本说明](docs/releases/project-design-keeper-1.6.0.md)。

Keeper 1.5.2 和络简 MCP 1.2.2 来自 GitHub 提交 [d22b29a](https://github.com/EverfIRE/ProjectDesign/commit/d22b29a70f91f6e6353677f6ed024c49311083b0)，修复了 Markdown 正文中双重转义的换行，详见 [1.5.2 版本说明](docs/releases/project-design-keeper-1.5.2.md)。

GitLab 版保留 AiToolSet 的安装路径和安装说明。未手动指定络简程序时，Keeper 优先查找同一市场中通过版本和文件哈希校验的络简 MCP。

本仓库承担 GitLab 内的独立开发维护与分发。首次迁移包含两个插件的完整开发源码和上游已发布的安装文件，保留原始作者和来源元数据。后续来自 GitLab 的独立开发应在提交记录和版本变更中注明。

NextGame 材质助手来自本仓库 [c613b55](https://gitlab-cd.seasungame.com/qiupeng/aitoolset/-/commit/c613b55) 的独立插件 1.1.0。1.2.0 为 GitLab 后续开发，迁入统一市场，改为显式读图、进程外解析并更新 8 张母材质的规范。

## 目录

- `.agents/plugins/marketplace.json` — AiToolSet 市场目录。
- `plugins/project-design-keeper/` — Keeper 的可安装发布文件。
- `plugins/luojian-mcp/` — 络简 MCP 的可安装发布文件，含第三方依赖许可。
- `sources/project-design-keeper/` — Keeper 的 TypeScript 源码、技能、依赖锁文件、测试和构建脚本。
- `sources/luojian-mcp/` — 络简 MCP 的 JavaScript 源码、技能、依赖锁文件、测试和构建脚本。
- `plugins/nextgame-materials/` — 材质助手可安装文件及材质规范。
- `sources/nextgame-materials/` — Python 源码、双宿主清单、依赖、打包与验证脚本。
- `othertools/<Tool>Source/` — 独立工具的开发源码、依赖锁文件和构建脚本。
- `othertools/<Tool>App/` — 独立工具的可运行发布包。

## 开发和更新

开发者在 `sources/` 修改源码，构建后更新对应的 `plugins/` 发布目录。Node.js 插件使用各自的 `package.json`。材质助手见[开发说明](sources/nextgame-materials/DEVELOPMENT.md)。

离线使用时，也可以注册本仓库的本地副本。请在终端中执行以下命令，并将路径替换为本机实际目录。

```powershell
codex plugin marketplace add D:/Projects/AiToolSet
```

同名市场只需注册一个来源。通过本地目录安装时，请保留该目录。

市场文件布局依据 [OpenAI 插件打包文档](https://developers.openai.com/plugins/build/plugins)。
