# AiToolSet 私有插件市场

AiToolSet 是面向团队的 GitLab 插件市场，可在支持 Git 市场的 ChatGPT 桌面端和 Codex 中安装以下插件。访问和更新仓库需要 GitLab 权限。

| 插件 | 版本 | 功能 |
| --- | --- | --- |
| ProjectDesignKeeper (`project-design-keeper`) | 1.1.1 | 维护项目设计知识库、工程约束及历史决策。 |
| 络简 MCP (`luojian-mcp`) | 1.0.3 | 在当前用户权限内读取和编辑络简服务器项目。 |
| NextGame 材质助手 (`nextgame-materials`) | 1.2.0 | 查询材质规范、图和依赖，显式同步已保存的项目材质。 |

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

ProjectDesignKeeper 与络简 MCP 通过本机 Node.js 运行，建议使用 Node.js 24。络简 MCP 需要个人服务器配置，见 [络简 MCP 配置文档](plugins/luojian-mcp/README.md#只配置服务器地址)。服务器地址、密码和会话等凭据应保存在个人本机配置中。

NextGame 材质助手需要 Python 3.11+、独立运行目录中的 `mcp==1.30.0` 和本机可信工程绑定。已有绑定可复用，首次使用见[运行环境与绑定](plugins/nextgame-materials/README.md)。查询可离线使用，显式读图需要同工程 UE、NxUEAgent、UE Python 和 VibeUE。

## 来源及维护

ProjectDesignKeeper 从 GitHub 上的 [EverfIRE/ProjectDesign](https://github.com/EverfIRE/ProjectDesign) 迁移到本 GitLab 仓库，原作者和发布版本为 EverfIRE / 1.1.1。原始发布提交为 [2117c4c](https://github.com/EverfIRE/ProjectDesign/commit/2117c4cbc4f94cb8e6c93721c4ea8a616bbf3f02)。

络简 MCP 1.0.3 的发布来源为同一 GitHub 项目的 [10e9f40](https://github.com/EverfIRE/ProjectDesign/commit/10e9f40df45df088712f3ad1d914f13316fc8d95)。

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

## 开发和更新

开发者在 `sources/` 修改源码，构建后更新对应的 `plugins/` 发布目录。Node.js 插件使用各自的 `package.json`。材质助手见[开发说明](sources/nextgame-materials/DEVELOPMENT.md)。

离线使用时，也可以注册本仓库的本地副本。请在终端中执行以下命令，并将路径替换为本机实际目录。

```powershell
codex plugin marketplace add D:/Projects/AiToolSet
```

同名市场只需注册一个来源。通过本地目录安装时，请保留该目录。

市场文件布局依据 [OpenAI 插件打包文档](https://developers.openai.com/plugins/build/plugins)。
