# 络简 MCP 1.2.0

新安装默认使用 `https://projectdoc.duckdns.org`，无需先创建配置文件。已有的本机连接配置继续有效。服务器地址只指定入口，未设置工程编号时，请先确认要加入的工程。

## 切换项目

配合 Keeper 1.5.0，在 Codex 中说“打开 Keeper 设置”，选择本机默认、当前 Codex 项目或仅当前会话。可以分别指定服务器、可选工程编号和后台同步开关。会话配置优先于项目配置，未指定的选项沿用上一级。

- 保存后下一次工具调用生效。切换连接后，先用 `connection` 确认地址、工程编号和配置范围，再用 `join_project` 加入目标工程。
- 多个会话可同时连接不同服务器。更换服务器或工程时，旧连接的密码、票据和文件交换目录不会随之转移。
- 需要临时切换工程时，可说“仅配置本次会话”。完成后在同一范围选择「恢复继承」即可。

## 安装和升级

需要 Node.js 22.13 或更高版本。首次使用请先运行 `codex plugin marketplace add EverfIRE/ProjectDesign --ref main`。已添加市场的用户可直接执行以下命令。

```sh
codex plugin marketplace upgrade project-design
codex plugin add luojian-mcp@project-design
codex plugin add project-design-keeper@project-design
```

重新加载 Codex 后新建任务。需要后台同步时，请在 Codex 中检查并信任 Keeper 的插件 Hook。

[连接与授权指南](https://github.com/EverfIRE/ProjectDesign/blob/luojian-mcp-v1.2.0/plugins/luojian-mcp/README.md) · [Keeper 1.5.0](https://github.com/EverfIRE/ProjectDesign/releases/tag/project-design-keeper-v1.5.0)
