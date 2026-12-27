# Phase 37 · MoE 动态重平衡交付摘要

**PARTIAL · 待人工验收及最终远端检查。** 开发分支 `codex/phase-37-expert-rebalancing`，起点 `2f5dd2d`，本地桌面受测应用 `68c4b669be9c186f543e841f7e674af4d73e090e`。后续归档提交仅加入验收报告和脱敏证据。最终 PR、头提交、检查与工件以 [GitHub 分支 PR](https://github.com/Polarzen/llm-deployment-lab/pulls?q=head%3Acodex%2Fphase-37-expert-rebalancing) 中的记录为准。

## 如何体验

从实验工具进入专家并行，选择复制与均衡，再进入动态重平衡。预览 RB01，逐批执行至第 3 批。阈值列观察到热点转向 E2/E3，批准新表。第 4 批 C 的第一选择改到 R1，第二选择仍在 R0。[查看选择和回送](evidence/phase37/p37-windows-rb01-choice-return-1380-900-1.png)。

在 RB02 把观察点切到边界 4，追踪 E0 的[出窗来源](evidence/phase37/p37-windows-rb02-window-origin-1040-760-1.png)。在 RB04 对比[上批回测与次批结果](evidence/phase37/p37-windows-rb04-after-1040-760-1.25.png)。在 RB12 进入[八卡矩阵末项](evidence/phase37/p37-windows-rb12-grid-last-choice-960-680-1.png)。完整步骤和逐批手算见[实验手册](PHASE_37_EXPERIMENTS.md)。

## 结果与限制

- 静态、固定周期、阈值、阈值与冷却四列独立结算。每批复用 Phase 36 固定表均衡执行。只有完整交付批次贡献滚动热度。决策最早在下一批生效。
- RB03 的二十批持续漂移中，阈值列节省 7680 步，三次等额开销各 2560 步即持平。RB04 交替热点中，相同策略比静态多用 1920 步。候选回测、沿用表复盘和用户实际服务单独记账。
- 实验继续完全离线。权重切换不计时间，不模拟迁移链路占用、双份峰值或中途回滚。真实推理引擎的吞吐不应从此处的仿真步直接推算。
- 工程 v17 以独立归档 v1 保存场景配置和最多两条比较。原生进程 4768 另存，进程 54776 重开，两条新历史和旧 LB、EP 复算通过。慢网重跑为 10496/8704/7808/8704，原记录不变。[合法差异定位](evidence/phase37/p37-native-legal-difference.png)显示保存 4、复算 3。

## 验证和交付边界

[逐项验收记录](PHASE_37_TEST_REPORT.md)收录 30 项核对依据、失败复测及正式人工步骤。620 项测试和 37 个参考工程通过。四种窗口组合共 32 个截面均无根页横向溢出。本机最大表执行 4386 ms，取消请求至确认 49 ms，慢链路和快链路各为 4951 ms、5352 ms。计时反映本机此次执行情况。

P37-29 仍需在真实 Windows 系统缩放 125% 下操作，并由用户用微软拼音录入「热度实验」。P37-30 需核实草稿 PR 最终头的 Ubuntu、Windows 和 windows-scheduling 三项检查以及 `windows-desktop-evidence`、`windows-scheduling-evidence`。实窗及原生记录以受测 SHA 为准。审查与验收完成前保持草稿状态。
