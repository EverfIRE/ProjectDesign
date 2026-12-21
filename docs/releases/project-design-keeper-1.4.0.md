# Project Design Keeper 1.4.0

Keeper 会优先遵守络简项目的结构化写入规则，按功能复用已有研发页和共享跟踪表。

## 络简研发记录

- 研发页按页面和正文规则归档。嵌入的「开发跟踪」智能表格按共享资料规则检查名称和引用位置。没有指定目录时，新建的默认功能页会优先沿用已有研发目录，否则放入「研发记录」。
- 不同工作目录可以复用同一个完整的 Keeper 模板和共享表。遇到多个候选、原件缺失或项目规则冲突时，先核对原件，保留人工内容和历史记录。
- 同一贡献者跨轮次重复提交同一任务的最新日常进展时，复用原事件号。决策、验收和更正仍按事件号分别保留。

## 本地项目文档

更新受管记录时，如果新旧清单指向同一份文档，误填的未登记 Markdown 路径会在预演中校正到原文件。项目可在 `docs/project-design/manifest.json` 的 `writePolicy.modulePaths` 中列出允许新建的模块路径。明确列出的路径优先于默认的备份、日期和版本后缀检查。

## 安装

已添加 ProjectDesign 市场的用户可以运行以下命令。使用络简集成时需要 Node.js 22.13 或更高版本。

```sh
codex plugin marketplace upgrade project-design
codex plugin add project-design-keeper@project-design
codex plugin add luojian-mcp@project-design
```

重新加载 Codex 并新建任务。已有目录绑定会保留，普通模式和 Easy 模式的授权、复核要求继续生效。

[络简 MCP 1.1.0](https://github.com/EverfIRE/ProjectDesign/releases/tag/luojian-mcp-v1.1.0) · [研发记录使用指南](https://github.com/EverfIRE/ProjectDesign/blob/project-design-keeper-v1.4.0/docs/releases/project-design-keeper-1.3.0.md)
