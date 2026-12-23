# ProjectDesignKeeper 1.6.1

Keeper 可以把进展记录中明确引用的项目说明文件关联到络简知识页。它按项目规则复用或创建来源页，写入前生成证据链接，写入后回读核对。任务表保留原始路径和证据，便于追溯。

自动同步仅处理支持的文本说明文件。需要上传 PDF、Office 文档或图片时，可使用络简 MCP 预演并核对 `localReferences`，再提交相同请求。

## 安装或升级

连接公司内网并确认有仓库读取权限。在桌面端打开 **插件 → 添加 → 添加插件市场**，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支选择 `main`。在 **AiToolSet** 中安装 ProjectDesignKeeper。使用络简联动时，请同时更新至络简 MCP 1.2.3。

已添加市场的用户可在 Codex CLI 中执行以下命令。

```powershell
codex plugin marketplace upgrade aitoolset
codex plugin add project-design-keeper@aitoolset
codex plugin add luojian-mcp@aitoolset
```

重启 Codex 后新建任务。详见[市场安装说明](../../README.md#安装)、[工程配置和研发记录流程](../../plugins/project-design-keeper/skills/distill-project-design/references/luojian-development.md)和 [络简 MCP 1.2.3](luojian-mcp-1.2.3.md)。
