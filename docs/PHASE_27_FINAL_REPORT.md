# Phase 27 交付报告

状态：Windows 微软拼音实窗验收通过。合并需以 [PR #32](https://github.com/Polarzen/llm-deployment-lab/pull/32) 当前提交的最终 CI 和审查结果为准。

- [Phase 26 真实基线](https://github.com/Polarzen/llm-deployment-lab/commit/34a19d632cb561986635be5ea543753daf459026)，独立分支 `codex/phase-27-multi-gpu-sharding`，[草稿 PR #32](https://github.com/Polarzen/llm-deployment-lab/pull/32)。
- `d3a29222` 的 [Windows、Ubuntu 与 Windows 专项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50647829533) 三项通过。规范化原生输入判定后，最终 CI 请查看 PR 的 Checks。详见 [逐项证据](PHASE_27_TEST_REPORT.md)。
- 原生微软拼音复验：Windows 11 Build 26300.10248、Electron 45.7.0、测试进程 1 倍显示缩放。实窗逐键输入 `shiyan`，候选框选词提交「实验」，独立按 Tab 后焦点到 `size`。报告 24 条原始事件、退出码 0、`osImeTested:true`；报告 SHA-256 `cb9574b2f6953deebaa44fd4155aab679b064f13e72c6d45a3261347468a6b2e`。受测产品代码来自 `d3a29222`，验收脚本 blob 为 `69c2111bf4997149aa945fa61af0bc676809f1d8`。
- 同名 GPU 不按名称或合计余额选择。16 / 16 时第二张卡缺 241,903,616 B，17 / 15 时余 41,650,816 B；成功时显存合计 9,073,741,824 B，停止后为零。Windows 验证定向压力增 1 B 令整轮失败。
- 原生文件选择、双卡工程与独立进程重开、A/B 和旧 Phase 26 E03 在 Windows 已有实验证据；旧记录复算仍为 10 / 7，活动分配没有随档案恢复。
- [操作手册](PHASE_27_EXPERIMENTS.md)覆盖从参考单卡到多卡诊断、释放和重开的操作。部署、调度、存储和 GPU 仍然是虚拟资源，不能推断真实硬件或性能。离线边界、报告兼容及旧批量限制保持不变。
