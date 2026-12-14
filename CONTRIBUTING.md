# 开发约定

使用 Node 24.16.0 和 npm。在项目根运行 `npm ci --ignore-scripts --no-audit --no-fund`，用 `npm run format` 格式化，提交前运行 `npm run check` 与 `npm run example`。Windows PowerShell 若限制 npm.ps1，可直接使用 npm.cmd。

使用 ESM 和可擦除的 TypeScript 语法，导入写明 .ts 后缀。领域逻辑不依赖视图。新增资源规则需附来源、单位、适用条件、未知项和独立算例。命令通过 Lab 原子提交，失败用例检查配置与事件均未改变。

提交聚焦单一变更，PR 说明运行证据和限制。不得加入模型权重、真实推理、远程下载、主机 shell 或私人数据。变更依赖时按[安全检查](docs/security/SAFETY_BOUNDARIES.md)更新锁文件和许可记录。
