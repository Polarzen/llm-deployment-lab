# Phase 10 测试报告

## 环境和命令

基线：main f3c2dc668da7516126718451905ef471bab24084，文件树 4c6171b51b640c5c1f44e9b5f2098c5ae0970345。独立工作树由 origin/main 建立；原工作树只保留用户的本地任务书副本。Windows、Node 24.16.0、npm 11.13.0、锁定 Electron 45.7.0；不更改依赖、锁文件、运行时权限或项目存储格式。用 `npm.cmd ci --ignore-scripts --no-audit --no-fund` 与项目既有 Electron 安装入口准备测试。CI 使用相同锁文件、固定 Node 与原安装步骤。

|类别|命令与覆盖|结果|
|---|---|---|
|Phase 9 基线|`npm.cmd run check`、7 个旧离线示例、构建、配置序列窗口与独立重启|142 项通过，0 失败、0 跳过；主线 CI 49498278490 双平台成功。|
|核心|`npm.cmd run check`|153 项通过，0 失败、0 跳过；TypeScript 与 Biome 均成功。|
|离线样例|`npm.cmd run example` 与 example:phase3/4/5/7/8/9/10|8 个入口执行成功；Phase 10 包含正向、反向、未知、下界超限和七节点路径五组。|
|Windows 全量回归|`desktop:build`；desktop:smoke、restart、review、review-restart、sampling、sampling-restart、adapter、adapter-restart、sequence、sequence-restart、transition、transition-restart|12 条窗口入口包括跨进程验证；原有断言未删除，Phase 9 扩展实际相邻差验证。|
|真实手动入口|`npm.cmd run desktop`，Windows 生产窗口|PASS：通过生产窗口的可访问控件打开 5→6、选择 320 MiB 样例、检查峰值步骤并返回工作区，实际显示 7,957,127,168 / 8,091,344,896 B，缺口 38,281,216 B；未注入测试快照。|
|远端矩阵|GitHub Actions Simulation，Windows 和 Ubuntu|最终草稿 PR 记录确切 head、结论和证据包。Ubuntu 仅运行核心／离线示例，不宣称 Linux 桌面验收。|

## 可复核证据

- `dist/desktop-smoke/phase10-results.json`、`phase10-restart.json`：界面逐项读取（含分项名、存活值、缺项、步与路径）；与 Node 结果深度比较。独立进程使用同一隔离测试应用资料，初始不应恢复草稿，然后重复操作。两文件的 Windows SHA-256 均为 `a1b37b738b7e0eb916e50b4642e087e271f74b7fd7125b38807734ef6c5234de`。
- Phase 9 的 `phase9-results.json`、`phase9-restart.json`：扩展后的两份实际相邻／跨界证据逐字节相同；SHA-256 `5fa2589ae85913da0a4861fca9da0952565aa0899aabfb5ccf5e955f46362f32`。
- `p10-order-over.png`、`p10-both-within.png`、`p10-scratch-unknown.png`、`p10-node-unknown.png`、`p10-path.png`、`p10-narrow.png`、`p10-narrow-unknown.png`、`p10-returned.png`：真实应用渲染。1040×760 DIP、125% 应用缩放；内部表格仍允许原有的局部横滚。示例项目的 A/B 序列化字节及左右方案当前草稿不变；项目 UI 没有独立脏标记字段，检查可观察的工作区状态及存档。
- 将安装、构建和测试过程与应用运行权限分开。Electron 测试只是隔离用户资料、处理原有原生打开／保存对话框，不改变产品计算；独立检查计算与未知状态，不把 Node 结果注入 Renderer。

## 诊断

Windows PowerShell 把 npm 的 Biome 建议 stderr 误当成终止错误；改为保留 stderr 日志并使用 npm 原始退出码，未改脚本，也未忽略非零退出。生产窗口初次查找简写按钮名失败，改用实际可访问名称及 TogglePattern 后通过。窄窗截图会把仍聚焦的复选框滚出视口；键盘用 Tab / Shift+Tab 重新聚焦后再继续，保留可见焦点断言。其余范围和独立预期逐项见[实验手册](PHASE_10_EXPERIMENTS.md)。
