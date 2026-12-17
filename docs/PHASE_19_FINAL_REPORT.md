# Phase 19 交付记录

此文件为发布前检查点：**PARTIAL**。代码和本地自动化证据已记录，远端双平台、Windows 完整证据与审查需对实际最终提交复核。

- 基线：`7cebcdda777d561fcb1f6fdcfac5980be570fb26`。
- 开发分支：`codex/phase-19-continuous-batching`。
- 交付内容：前置复核、只读调度快照、不等长请求布局、时间线、两策略逐步账单、离线示例及桌面验证路径。
- 核心演示：t=1 时固定批次等待，连续补入 C；结束步 6 / 4；S=0 串行；同 S=381 时 SGLang 与 vLLM 资源账单不同。
- [规则](architecture/REQUEST_SCHEDULING.md) · [逐项验收入口](PHASE_19_EXPERIMENTS.md) · [本地测试及待核验项](PHASE_19_TEST_REPORT.md)。
- 草稿 PR 保持不自动合并；不发布、不启动 Phase 20。真实模型行为与性能不在范围内。
