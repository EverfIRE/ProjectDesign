# 络简 MCP 1.0.4

受保护工程现在可以在浏览器中登录并授权本机使用。Keeper 1.3.0 和其他本机 MCP 进程可以复用同一系统用户已确认且仍有效的授权。

## 更新内容

- 首次加入受保护工程时，`join_project` 打开配对服务器的 HTTPS 授权页。核对服务器、项目、账号和角色后，由本人完成 WPS 登录或输入项目密码并确认。无需把凭据交给 AI。
- 客户端重启后可以复用有效授权。读取遇到会话失效时可恢复一次。写入结果不明确时，先重新加入，检查修订号和目标内容。
- 切换账号前用 `logout_project` 撤销该工程的本机授权。撤销不会修改原来显式配置的密码和会话。WPS 工程成员和组权限由服务管理员配置。
- 读取工程概览时可获得服务端提供的编辑指引。文件交换目录与本机授权目录需要分开。

## 安装和检查

需要 Node.js 22.13 或以上版本，建议使用 Node.js 24。浏览器授权要求使用 HTTPS，并且服务器已支持 MCP 工程授权。原有开放工程和已配置身份的加入方式继续可用。

首次安装请打开桌面端「插件 → 添加 → 添加插件市场」，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支选择 `main`，然后从 AiToolSet 安装络简 MCP。已添加该市场时，可用以下命令更新。

```sh
codex plugin marketplace upgrade aitoolset
codex plugin add luojian-mcp@aitoolset
```

重新加载 Codex 并新建任务。第一次检查可以说「用络简 MCP 查看我的连接和可访问的项目，不修改内容」。如需 Keeper 自动记录，先核对 [Easy 模式和普通模式的绑定规则](project-design-keeper-1.3.0.md)。

GitHub 上游标签为 `luojian-mcp-v1.0.4`。内网安装与配置详见[络简 MCP 说明](../../plugins/luojian-mcp/README.md)。
