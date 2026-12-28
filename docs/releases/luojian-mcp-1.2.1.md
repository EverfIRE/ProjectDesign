# 络简 MCP 1.2.1

本版同步自 GitHub 上游提交 [e9190d9](https://github.com/EverfIRE/ProjectDesign/commit/e9190d9)，与 ProjectDesignKeeper 1.5.1 配套。

- 未指定连接时，默认使用本机 HTTPS 地址 `https://127.0.0.1:3210`。
- 本机服务尚未启动时，客户端可以先读取默认连接，首次真实调用时再完成证书配对。
- 服务器、项目和会话的明确配置保持原有优先级。
- 旧配置中的本机授权范围不会被发送到新的公共服务器。

在 AiToolSet 中更新市场后安装 `luojian-mcp@aitoolset`。受保护工程的登录和授权仍由本人在浏览器中完成。
