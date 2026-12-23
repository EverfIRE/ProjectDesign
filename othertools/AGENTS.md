# 独立工具开发与发布

- `othertools/` 存放 Codex 插件和 MCP 服务以外的独立工具。每个工具使用同名的一对目录，`<Tool>Source/` 用于开发，`<Tool>App/` 用于发布，目录名沿用工具原有大小写。
- 在 `<Tool>Source/` 维护源码、依赖锁文件和构建脚本。`out/`、`tests/` 和 `artifacts/` 仅保留在本地，源码归档也排除这三个目录。仓库中的源码可以独立构建。在 `<Tool>App/` 提交构建生成的完整可运行包、依赖许可和使用说明。独立工具从发布目录直接运行或安装。
- 更新时先在源码目录构建并验证，然后用完整构建产物更新发布目录，同时清理已从新包移除的旧文件。源码和发布包随同一版本同步到 GitHub 的 `EverfIRE/ProjectDesign` 与 GitLab 的 `qiupeng/aitoolset`，目录结构保持一致。
- Forma 3D 在 `Forma3DSource/` 运行 `.\Build.ps1 -Restore`，使用 `out/package/` 的内容更新 `Forma3DApp/`。使用说明见 [Forma 3D README](Forma3DApp/README.md)。
