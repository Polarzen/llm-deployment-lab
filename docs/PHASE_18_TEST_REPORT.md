# Phase 18 · 测试报告

## 基线与前置回归

`b8620da5d1a623ba803062ed5f9398f1239b7afb` 已合并 Phase 17 PR #20。该基线的 [Windows / Ubuntu CI 49992853618](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49992853618) 两项成功。Windows 基线原有 224 项自动化测试通过。在修复前另跑 4 条回归，均被原实现漏过；修复提交 `773bca6` 后 228 项通过。

|阻断项|基线|修复后|
|---|---|---|
|P18-01|登记值通过但 MLA 固定每槽成本超出安全整数|登记立即拒绝，不改目录、revision 或项目|
|P18-02|固定 Qwen 几何可夹带额外 MoE 字段|按真实目录拒绝，合法旧样本保持|
|P18-03|GPU 不可用时未独立复核两池可推导值|可独立复算的 RAM 和有效 GPU 预算仍严格验算；联动篡改不会通过|
|P18-04|单侧已执行点被省略|保留正常报告的权重、缓存、预算、需求和余量原值；不输出未计算的差|

## Windows 本地检查

Node 24.16.0；通过 `npm.cmd run check`（类型、lint、237 测试，0 失败 0 跳过）、`npm.cmd run desktop:build`、Phase 1 及 Phase 3–18 中 16 个现有/新增离线示例。原有 24 个桌面入口均在 Windows 通过。初轮的报告重启、序列键盘/后继、身份/后继、容量重启共 6 个入口失败，分别串行复测且保留原断言后通过；其中两个后继入口的初次失败是缺少对应第一轮产物。历史目录不因新增字段升级。逐项见 [P18-01 至 P18-28](PHASE_18_EXPERIMENTS.md)。

Windows 两进程使用 `desktop:smoke:prefix` 和 `desktop:smoke:prefix-restart`。记录 1380×900 @100%、1040×760 @100% / @125%，各跑 S=0/381/384/4096 的真实模拟事件，并保存精确账单、CSS 视口、键盘焦点及独立轨迹。首次运行中发现终端 Tab 捕获、原生详情激活和测试精确账单读取问题，修复后完成前缀主路径及隔离重放。复测的独立进程 PID 为 74736、53892；每个进程有 146 条焦点记录、12 条实际运行轨迹。三组 CSS 视口分别为 1380×900、1040×760、832×608。归一化结果逐字节相等（SHA-256 `ED789C00D5D7A28DD01D3DA72D6D01176BB3A4F3D9AFD4F497DC015C755F5AE9`），而原始进程文件不同。非整块和 65,536 并发的布局通过窗口断言。

独立生产入口使用 `node desktop/prefix-production-smoke.cjs`，该脚本实际启动 `npm.cmd run desktop`，生产 PID 23972 验证通过。原生保存/打开对话框通过测试实例的 Windows 控件操作，未使用存档替身；之前通用自动化选择器未找到控件，修正控件定位后通过。四次实际新增分配为 0／8,589,934,592／8,589,824,000／8,452,984,832 B。生产保存为项目 6，重开后隔离轨迹重放一致：6 个事件、7 个动作、2 项分配。

证据本地输出目录为 `dist/desktop-smoke/`，文件 `phase18-normal-process.json`、`phase18-restart-process.json`、`phase18-results.json`、`phase18-restart.json` 与 `p18-*.png`。生产证据为 `phase18-production.json`、`p18-production-no-prefix.png`、`p18-production-capacity.png`、`p18-production-replay.png`。本地归档为 `dist/phase18-windows-evidence.zip`。最终 Windows / Ubuntu CI 和草稿 PR 暂不能记为通过，见 [交付报告](PHASE_18_FINAL_REPORT.md)。
