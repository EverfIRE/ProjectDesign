# 络简 MCP 1.2.3

预演 Markdown 页面时，络简 MCP 可以识别当前工作区中明确引用的说明文件，按项目目录规则复用或创建来源页，并在正文中链接来源。

- 使用 `preview_changes` 查看 `localReferences`，核对来源文件、放置位置和处理结果，再应用相同请求。
- 支持的文本文件可作为来源页保存。适用的二进制附件在应用变更时上传。文件读取或归档不符合条件时保留路径，便于核对。
- 已有来源页会被复用。文件内容已变化时，工具保留路径以供核对，避免覆盖已保存的版本。

## 安装或升级

连接公司内网并确认有仓库读取权限。在桌面端打开 **插件 → 添加 → 添加插件市场**，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支选择 `main`。在 **AiToolSet** 中安装络简 MCP。使用 Keeper 联动时，请同时更新至 Keeper 1.6.1。

已添加市场的用户可在 Codex CLI 中执行以下命令。

```powershell
codex plugin marketplace upgrade aitoolset
codex plugin add luojian-mcp@aitoolset
codex plugin add project-design-keeper@aitoolset
```

重启 Codex 后新建任务。详见[市场安装说明](../../README.md#安装)、[支持的文件与预演规则](../../plugins/luojian-mcp/README.md#本地说明文件)和 [Keeper 1.6.1](project-design-keeper-1.6.1.md)。
