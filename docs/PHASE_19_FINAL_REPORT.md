# Phase 19 交付记录

- 基线：`7cebcdda777d561fcb1f6fdcfac5980be570fb26`。开发分支：`codex/phase-19-continuous-batching`。
- 交付方式：[草稿 PR #22](https://github.com/Polarzen/llm-deployment-lab/pull/22)。最终验收结论、HEAD 和同一提交的双平台结论以 [PR 交付说明](https://github.com/Polarzen/llm-deployment-lab/pull/22)及其 [Checks](https://github.com/Polarzen/llm-deployment-lab/pull/22/checks) 为准。本文件不把后续提交的检查预写为通过。
- 交付内容：报告证据和历史账单修复、只读调度快照、不等长请求布局、双策略逐步时间线和显存账单、离线示例与真实窗口证据。
- 同一四请求队列，S=384：t=1 固定只运行 A，连续运行 A、C；C 分别在 t=4 与 t=1 准入；最后完成步 6 / 4，等待 5 / 0，峰值均为 8,589,824,000 B。S=0 均 t=8；第二条试算差 14,045,184 B，不计入已分配。S=381 时 SGLang 恰好容纳，vLLM 差 479,232 B。
- Windows [原生验证证据](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50062661134/artifacts/17120352977)记录了两个独立 Electron 进程、时间线逐字段对比以及生产入口原生保存、清空工作区、重开复算。该记录对应 `df29fc0`；新增生产进程退出重启、32 行长表和最终提交的证据须查看 PR 最新 Checks。
- 测试环境的系统显示缩放是 100%；125% 项为真实 Electron 窗口的页面缩放模拟，非 125% Windows 系统 DPI 实测。显存和逻辑步都是离线模拟，不能代表真实速度、延迟或加速。
- 复核入口：[架构规则](architecture/REQUEST_SCHEDULING.md) · [28 项证据索引](PHASE_19_EXPERIMENTS.md) · [测试过程与复测](PHASE_19_TEST_REPORT.md)。
- 等待审查，不自动合并、发布或启动 Phase 20。
