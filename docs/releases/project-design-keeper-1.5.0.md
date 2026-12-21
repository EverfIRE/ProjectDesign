# Project Design Keeper 1.5.0

后台同步默认开启，和本地知识包的 Easy 模式分开设置。配合络简 MCP 1.2.0，新安装默认使用 `https://projectdoc.duckdns.org`。

## 首次使用

在 Codex 中检查并信任 Keeper 的三个插件 Hook，以编辑身份加入目标工程。Keeper 会自动绑定尚未关联的开发目录，创建或复用研发页和共享跟踪表。只读访问、登录未完成和已明确解绑的目录不会触发自动绑定。已有绑定会保留。

普通研发进展可静默同步。Easy 模式默认关闭，本地知识包写入以及决策、验收和更正仍需确认。敏感内容和修改他人记录始终需要复核。

## 单独设置项目或会话

在 Codex 中说“打开 Keeper 设置”。在「络简连接与后台同步」中选择作用范围，保存后下一次调用生效。

- **本机默认**适用于全部沿用默认值的项目。
- **当前 Codex 项目**可以指定本项目的服务器、工程编号或后台开关。
- **仅当前会话**优先级最高。同一项目的其他会话保持原来的设置。

暂停同步会保留绑定、待发记录和回执。单独指定的连接分别保存这些数据。切换连接后请重新核对并加入工程。选择「恢复继承」即可回到上一级设置。

## 安装和升级

使用络简集成需要 Node.js 22.13 或更高版本。首次使用请先运行 `codex plugin marketplace add EverfIRE/ProjectDesign --ref main`。已添加市场的用户可直接执行以下命令。

```sh
codex plugin marketplace upgrade project-design
codex plugin add luojian-mcp@project-design
codex plugin add project-design-keeper@project-design
```

重新加载 Codex 后新建任务。用 `get_settings` 查看当前生效的配置和后台同步开关。

[络简 MCP 1.2.0](https://github.com/EverfIRE/ProjectDesign/releases/tag/luojian-mcp-v1.2.0) · [配置与授权指南](https://github.com/EverfIRE/ProjectDesign/blob/project-design-keeper-v1.5.0/plugins/luojian-mcp/README.md)
