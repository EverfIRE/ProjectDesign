# 络简 MCP 1.2.4

引用本地 Markdown 文件时，络简 MCP 会检查服务端是否支持 Markdown 资料。支持时，来源页同时出现在项目资料库。正文链接与资料卡打开同一个可编辑页面。

- 同名且内容一致的原件复用现有资料页，保留团队已做的编辑。
- 同名资料内容不同或已归档时，保留原始路径，便于在资料库核对。
- 服务端未启用 Markdown 资料时，继续生成原有的说明页。项目的归档和命名规则继续生效。

已有市场注册的用户可刷新目录并更新两个插件。

```sh
codex plugin marketplace upgrade project-design
codex plugin add luojian-mcp@project-design
codex plugin add project-design-keeper@project-design
```

[Codex 市场安装说明](https://github.com/EverfIRE/ProjectDesign#install-from-the-codex-plugin-marketplace) · [Markdown 资料用法](https://github.com/EverfIRE/ProjectDesign/blob/luojian-mcp-v1.2.4/plugins/luojian-mcp/README.md#markdown-资料) · [Keeper 1.6.2](https://github.com/EverfIRE/ProjectDesign/releases/tag/project-design-keeper-v1.6.2)
