# AiToolSet 插件市场与目录硬约束

本文件适用于整个仓库。新增、迁移或发布插件时必须遵守以下规则。普通文档修改无需重新打包插件。

## 统一市场入口

- 团队只需添加一次 **AiToolSet**，即可在同一市场中选择已发布的插件。市场 ID 固定为 `aitoolset`，显示名为 `AiToolSet`。
- 安装说明必须优先写明桌面端入口「插件 → 添加 → 添加插件市场」，填写 Git 仓库地址 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支为 `main`。需要内网连接和仓库读取权限。
- 插件即使提供 MCP 服务，也必须能从市场安装。不得要求用户逐个选择「添加 MCP 服务器」、下载源码或手工复制发布文件才能安装市场版。另有运行环境、登录或工程绑定要求时，单独说明。
- 根目录的 `.agents/plugins/marketplace.json` 是 AiToolSet 的唯一发布清单。每个插件只登记一次，`name` 为插件 ID，`source.source` 为 `local`，`source.path` 为 `./plugins/<id>`，相对于仓库根目录解析。禁止指向源码、压缩包、本机绝对路径或个人插件缓存。

## 目录与命名

| 路径 | 必须遵守的约定 |
| --- | --- |
| `sources/<id>/` | 维护完整开发源码、插件清单、技能源文件、测试、依赖声明与锁文件、构建和打包脚本。 |
| `plugins/<id>/` | 只提交可直接安装的发布文件。沿用现有的 `.codex-plugin/plugin.json` 清单，按需包含 `.mcp.json`、`skills/`、`dist/`、运行资源、说明和许可证。 |
| `README.md` | 维护根市场的安装入口、插件名称、ID、版本、运行条件及必要配置。 |

- `<id>` 使用小写英文字母、数字和连字符。插件清单的 `name`、源码目录名、发布目录名和市场条目名必须一致，例如 `project-design-keeper`。界面名称单独使用 `interface.displayName`，例如 `ProjectDesignKeeper`。版本写入清单，目录名和显示名不得追加版本、时间戳或提交哈希。
- 新插件不得在仓库根目录另建 `<id>-plugin/`、独立市场或嵌套一套仓库目录。其他宿主的适配器和打包脚本放入对应的 `sources/<id>/`。
- 发布目录必须能独立运行。插件清单引用的本地资源和 MCP 启动文件必须随包提供，不得依赖仓库内的 `sources/` 或开发机路径。禁止提交个人配置、凭据、缓存、`node_modules/` 和个人安装包。
- NextGame 材质助手已迁入根市场。维护 `sources/nextgame-materials/` 和 `plugins/nextgame-materials/` 时，保留 GameBuddy、Codex 和 stdio 入口的兼容性。同步 GitHub 插件时必须保留 GitLab 独立开发的插件及其市场条目。
- Keeper 与络简 MCP 的研发记录联动依赖两者的兼容版本。升级其中一个时必须一起同步、构建和验证另一个，不能只更新单个发布目录。

独立工具在 `othertools/` 下按 `<Tool>Source/` 和 `<Tool>App/` 成对开发与发布。完整流程见 [独立工具开发与发布](othertools/AGENTS.md)。

## 变更与发布验收

1. 从 `sources/<id>/` 修改并测试，使用插件自己的打包流程生成或同步 `plugins/<id>/`。不得只修改发布副本。发布时核对源清单、发布清单和根 README 的版本。迁移代码要记录上游仓库、版本或提交，区分导入内容与 GitLab 后续开发。
2. 核对根市场条目与发布目录一一对应，检查插件清单及其引用的文件均已纳入 Git。新增插件不得覆盖或移除其他条目。
3. 发布前用独立的 `CODEX_HOME` 从仓库根目录执行 `codex plugin marketplace add .`，列出市场并安装受影响的插件。发布后换用干净环境，从 GitLab 重复验证。以下命令以 ProjectDesignKeeper 为例，验证其他插件时替换 `@aitoolset` 前的 ID。

```powershell
codex plugin marketplace add https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git --ref main
codex plugin list --marketplace aitoolset --available --json
codex plugin add project-design-keeper@aitoolset
codex plugin list --marketplace aitoolset --json
```

只有远端市场能列出并安装目标版本，且安装结果显示来源为上述 Git 地址、插件已启用，才能报告市场发布成功。只完成本地验证时，明确说明验证范围。
