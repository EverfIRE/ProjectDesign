# 络简 MCP 1.2.3

预演 Markdown 页面时，络简 MCP 可以识别当前工作区中明确引用的说明文件，按项目目录规则复用或创建来源页，并在正文中链接来源。

- 使用 `preview_changes` 查看 `localReferences`，核对来源文件、放置位置和处理结果，再应用相同请求。
- 支持的文本文件可作为来源页保存。适用的二进制附件在应用变更时上传。文件读取或归档不符合条件时保留路径，便于核对。
- 已有来源页会被复用。文件内容已变化时，工具保留路径以供核对，避免覆盖已保存的版本。

## 升级

刷新 Codex 的 `project-design` 插件市场，并更新络简 MCP 和 Keeper。使用本地证据链接的 Keeper 用户应同时升级到 1.6.1。

```sh
codex plugin marketplace upgrade project-design
codex plugin add luojian-mcp@project-design
codex plugin add project-design-keeper@project-design
```

重启 Codex 后新建任务。首次使用请按[市场安装说明](https://github.com/EverfIRE/ProjectDesign#install-from-the-codex-plugin-marketplace)添加市场。[支持的文件与预演规则](https://github.com/EverfIRE/ProjectDesign/blob/luojian-mcp-v1.2.3/plugins/luojian-mcp/README.md#本地说明文件) · [Keeper 1.6.1](https://github.com/EverfIRE/ProjectDesign/releases/tag/project-design-keeper-v1.6.1)
