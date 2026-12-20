# Phase 27 交付报告

状态：**PARTIAL**。已核实一轮 Windows、Ubuntu 与 Windows 原生三项绿色，最终复审版及系统中文输入法证据待补，不能仅凭 CI 合并。

- [Phase 26 真实基线](https://github.com/Polarzen/llm-deployment-lab/commit/34a19d632cb561986635be5ea543753daf459026)，独立分支 `codex/phase-27-multi-gpu-sharding`，[草稿 PR #32](https://github.com/Polarzen/llm-deployment-lab/pull/32)。
- 最近已核实：候选 `5e80fab1` 的 [双平台与 Windows 专项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50645458560)，[Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50645458560/artifacts/17374405234)。详见 [逐项证据与未测范围](PHASE_27_TEST_REPORT.md)。
- 同名 GPU 不按名称或合计余额选择。16 / 16 时第二张卡缺 241,903,616 B，17 / 15 时余 41,650,816 B；成功时显存合计 9,073,741,824 B，停止后为零。Windows 验证定向压力增 1 B 令整轮失败。
- 原生文件选择、双卡工程与独立进程重开、A/B 和旧 Phase 26 E03 在 Windows 已有实验证据；旧记录复算仍为 10 / 7，活动分配没有随档案恢复。
- [操作手册](PHASE_27_EXPERIMENTS.md)覆盖从参考单卡到多卡诊断、释放和重开的操作。部署、调度、存储和 GPU 仍然是虚拟资源，不能推断真实硬件或性能。离线边界、报告兼容及旧批量限制保持不变。
