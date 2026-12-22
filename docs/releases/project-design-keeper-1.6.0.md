# Project Design Keeper 1.6.0

Keeper 会优先复用络简项目已有的任务表。以编辑身份加入后，后台 Hook 可以直接绑定兼容表格。项目没有自定义任务结构时，继续使用 Keeper 默认模板。

## 研发跟踪

- 按项目的唯一键更新原任务行，保留历史和人工字段。标准周表用络简署名、ISO 周次和任务 ID 定位原行。
- 按项目目录规则复用或归档知识页，在同一批次写入任务关联、知识页回链和父目录摘要。
- 写入后回读任务行及页面。遇到目录或共享引用冲突时，将记录留在本地待发队列，具体问题可通过 `development_context` 查看。
- 汇总按上海自然日查询，区分有实际日期的进展和只有周次的历史依据。

## 安装或升级

在 Codex 插件市场刷新 `project-design`，安装或更新 `project-design-keeper`。首次使用可先添加 [ProjectDesign 市场](https://github.com/EverfIRE/ProjectDesign)。

```sh
codex plugin marketplace add EverfIRE/ProjectDesign --ref main
```

已有市场注册可直接刷新并安装。

```sh
codex plugin marketplace upgrade project-design
codex plugin add project-design-keeper@project-design
```

络简集成使用络简 MCP 1.2.2 和 Node.js 22.13 或更高版本。重启 Codex 后，新建任务并以编辑身份加入工程。自定义字段、任务键和归档规则见[工程配置说明](../../plugins/project-design-keeper/skills/distill-project-design/references/luojian-development.md)。
