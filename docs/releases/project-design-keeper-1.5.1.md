# Project Design Keeper 1.5.1

本版同步自 GitHub 上游提交 [e9190d9](https://github.com/EverfIRE/ProjectDesign/commit/e9190d9)，与络简 MCP 1.2.1 配套。

- 未指定连接时，Keeper 使用本机络简默认地址 `https://127.0.0.1:3210`。
- 在 Keeper 设置中可选择「使用本机络简」，按需修改端口并保存。
- 已有的本机、项目和会话连接配置保持不变。
- 首次访问本机服务时，络简 MCP 会在实际调用前核对并缓存服务证书。

从 AiToolSet 更新 Keeper 和络简 MCP 后，新建 Codex 任务并核对 Keeper 的三个 Hooks。Easy 模式和后台同步开关仍然分别生效。
