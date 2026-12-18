# Phase 20 · 交付记录

当前状态：**PARTIAL，最终远端验收待定**。Phase 20 从已验证的 Phase 19 PR #22 提交 483a845e20ad9173a1b5f08f4efd79db75225a08 开发。分支 `codex/phase-20-chunked-prefill`；对齐进入 main 的 Phase 19 后续基线后，以 Phase 20 草稿 PR 的最终提交、检查和证据包为交付版本。未经单独授权不合并任何 PR，不进入 Phase 21。

## 内容

- 修复 v4 复核、同到达组队列编辑、旧历史试算、来源绑定与窄窗布局。
- 支持 T 预算、两种预填充策略、首个输出、精确工作与显存账单、等待解释和长路径回看。
- 保留既有部署、旧调度、A/B、项目、报告及重放。不运行真实模型或训练，不联网，不读取实际权重，也不增加项目格式；输出只有离线逻辑步与资源模型。
- [28 项证据索引](PHASE_20_EXPERIMENTS.md) · [测试与复现](PHASE_20_TEST_REPORT.md) · [用户路径和规则](architecture/REQUEST_SCHEDULING.md)。

最终状态只在收到对应提交的双平台 CI、真实窗口及原始证据后更新。当前文档不宣称 PASS。
