# Project Design Keeper 1.6.1

Keeper 可以把进展记录中明确引用的项目说明文件关联到络简知识页。它按项目规则复用或创建来源页，写入前生成证据链接，写入后回读核对。任务表保留原始路径和证据，便于追溯。

自动同步仅处理支持的文本说明文件。需要上传 PDF、Office 文档或图片时，可使用络简 MCP 预演并核对 `localReferences`，再提交相同请求。

## 升级

与络简 MCP 1.2.3 配套更新。刷新 Codex 的 `project-design` 插件市场后安装两个插件，重启 Codex 并新建任务。

```sh
codex plugin marketplace upgrade project-design
codex plugin add project-design-keeper@project-design
codex plugin add luojian-mcp@project-design
```

[首次安装说明](https://github.com/EverfIRE/ProjectDesign#install-from-the-codex-plugin-marketplace) · [工程配置和研发记录流程](https://github.com/EverfIRE/ProjectDesign/blob/project-design-keeper-v1.6.1/plugins/project-design-keeper/skills/distill-project-design/references/luojian-development.md) · [络简 MCP 1.2.3](https://github.com/EverfIRE/ProjectDesign/releases/tag/luojian-mcp-v1.2.3)
