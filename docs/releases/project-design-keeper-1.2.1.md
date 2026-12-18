# Project Design Keeper 1.2.1

修复 Windows 上多个操作同时读取和清理缓存时，临时文件短暂拒绝访问可能导致读取中断的问题。此版保留 1.2.0 的功能文档、三张关联表、审批和自动记录功能。

- 只对符合 Keeper 命名规则的两类临时文件，在 Windows 读取文件信息遇到 `EPERM` 时额外尝试最多三次，依次等待 5、10 和 20 毫秒。
- 每次重新读取实际状态。持续拒绝访问时仍报错，文件确实消失时继续核对目标文件、链接数量和所属关系。不会重试删除、提交或远程写入操作。
- Windows 安装测试按当前插件根目录的实际条目数构造旧备份样本。硬链接测试结束时允许系统短暂延迟清理临时目录。

从 ProjectDesign 市场更新 `project-design-keeper@project-design` 后，新开 Codex 任务。如出现 Hooks 审核提示，请本人核对。建议配合络简 MCP 1.0.4 使用。原有绑定和本地知识包无需迁移。

发行标签为 `project-design-keeper-v1.2.1`。附件包含 `project-design-keeper-1.2.1.zip` 和 `SHA256SUMS.txt`。[研发记录使用指南](https://github.com/EverfIRE/ProjectDesign/blob/project-design-keeper-v1.2.1/docs/releases/project-design-keeper-1.2.0.md)中的绑定、审核和汇总步骤继续适用。
