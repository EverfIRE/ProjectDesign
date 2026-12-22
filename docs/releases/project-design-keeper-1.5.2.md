# ProjectDesignKeeper 1.5.2 与络简 MCP 1.2.2

两个插件同步自 [GitHub 上游提交 d22b29a](https://github.com/EverfIRE/ProjectDesign/commit/d22b29a70f91f6e6353677f6ed024c49311083b0)。已添加 AiToolSet 的用户可执行 `codex plugin marketplace upgrade aitoolset`，确认两个插件都已更新后新建任务。

## Markdown 页面换行

络简 MCP 会把正文里双重转义的换行还原为实际换行。例如，写入 `当前结论\n\n## 最近变更\n内容` 时，「最近变更」会单独成行并显示为二级标题。正常排版的代码块中用于演示的 `\n` 会保留。页面标题和资源名称不做这种转换。

页面规划、批量写入、正文块更新和 Markdown 导入共用此处理逻辑。预览和提交使用相同的正文。更新插件不会自动改写历史页面。

## 插件联动

Keeper 已加入络简 MCP 1.2.2 的文件哈希校验。内网版继续优先识别同一 AiToolSet 市场中的配套插件。现有连接和后台同步设置可继续使用，详见[络简配置说明](../../plugins/luojian-mcp/README.md#默认连接和后台同步)。
