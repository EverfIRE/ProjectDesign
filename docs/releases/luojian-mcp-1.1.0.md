# 络简 MCP 1.1.0

编辑页面前，可以先用只读工具 `plan_page` 确认目标目录、页面和共享资料。项目在络简中设置的 `AI_RULES.json` 结构化规则优先。工具只补齐目标路径缺少的层级，已有页面保留原位置。

## 写入与复用

- 优先用 `pageId`、`blockId` 和 `resourceId` 定位原件。相同内容返回 `unchanged`，有改动时可将计划交给 `preview_changes` 核对，再用 `apply_changes` 提交。
- 没有对应目录规则时，新正文页默认放入「项目文档」，智能表格和电子表格页放入「表格」，白板页放入「白板」。可以通过 `parentId` 或 `directory` 指定符合项目规则的路径。
- 批量操作、原生操作和导入会检查最终结构中的同级重名页面、同名资料、图表和常见副本。导入预演返回 `blocked` 时，先核对原件 ID。历史文件会保留。
- 重新上传同名附件时，长度和 SHA-256 一致就复用原件。内容不同或无法核实会提示核对共享引用，再用 `replace_asset` 原位替换。

## 安装

需要 Node.js 22.13 或更高版本。已添加 ProjectDesign 市场的用户可以运行以下命令。

```sh
codex plugin marketplace upgrade project-design
codex plugin add luojian-mcp@project-design
```

重新加载 Codex，新建任务后即可使用。配合 Keeper 自动记录研发进展时，建议同时更新到 Keeper 1.4.0。

[安装与写入示例](https://github.com/EverfIRE/ProjectDesign/blob/luojian-mcp-v1.1.0/plugins/luojian-mcp/README.md) · [Keeper 1.4.0](https://github.com/EverfIRE/ProjectDesign/releases/tag/project-design-keeper-v1.4.0)
