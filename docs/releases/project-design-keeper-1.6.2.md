# Project Design Keeper 1.6.2

配套使用络简 MCP 1.2.4 时，Keeper 会根据服务端能力，将明确引用的本地 Markdown 证据链接到项目资料库。已归档或同名内容不同的资料保留原始路径供核对。服务端未启用 Markdown 资料时，Keeper 继续使用说明页。

请在 Codex 刷新 `project-design` 插件市场并同时更新两个插件。重启 Codex 后新建任务。

```sh
codex plugin marketplace upgrade project-design
codex plugin add project-design-keeper@project-design
codex plugin add luojian-mcp@project-design
```

[Codex 市场安装说明](https://github.com/EverfIRE/ProjectDesign#install-from-the-codex-plugin-marketplace) · [Keeper 研发记录流程](https://github.com/EverfIRE/ProjectDesign/blob/project-design-keeper-v1.6.2/plugins/project-design-keeper/skills/distill-project-design/references/luojian-development.md#markdown-证据资料) · [络简 MCP 1.2.4](https://github.com/EverfIRE/ProjectDesign/releases/tag/luojian-mcp-v1.2.4)
