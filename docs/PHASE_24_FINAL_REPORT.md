# Phase 24 · 部署修复交付报告

## 原始交付与合并

[PR #27](https://github.com/Polarzen/llm-deployment-lab/pull/27) 的提交 `dc23d73` 已合入 [main · ae9a7f1](https://github.com/Polarzen/llm-deployment-lab/commit/ae9a7f156203c5b0911eb1f03cfaf596bcfdaec6)。两者源码树相同。[PR 的三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50262540775) 通过，包含 Windows 修复流程、独立重启和原生文件往返。[桌面证据包](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50262540775/artifacts/17212860023) 对应该次交付。

## 合并后复核

复核发现原覆盖未区分超额压力下的最低扩容量与当前缺口，也未检测权重和缓存之间等额反向的分配偏差。另有两种会影响确认与恢复的表单输入，分别是改回原容量的设备草稿和数值相等但语法非法的上下文。补修验证单列在[测试报告](PHASE_24_TEST_REPORT.md)中。原 PR 的 CI 仅证明原提交的检查结果。

## 最初的本地记录（推送前）

当时记录为 PARTIAL，等待远端交付。以下结果保留原有时间范围。

- 基线：main 242a5f149f3f76584ea42d1694fb895021535bcc。分支：codex/phase-24-deployment-repair-options。
- 产品：原诊断区对照扩容、上下文、并发、KV 布局、GPU 层数、权重精度。按确认只提交单字段，再由既有 Workspace 调度一次。数字来自原有部署检查，不复制预览账本。
- 复核主例：原 GPU 缺 483,807,232 B；4500 可用，4501 超限；30 层转移 567,108,864 B 到 RAM；仅清掉旧 GPU 缺口不代表新方案通过。运行后可精确对账、Stop 和恢复，恢复后不自动运行。
- 安全与兼容：不增加实模型、在线请求、运行时依赖、IPC、宿主命令或文件格式。场景、配置版本与运行 ID 不一致不会执行。工程不保存候选选择或恢复凭据。
- Windows 本机公开检查：285 通过、0 失败；原公共示例及 Phase 24 示例通过。Phase 23 基线的[三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50257737204)通过，不能替代本分支 CI。
- 本机证据和范围：[测试报告](PHASE_24_TEST_REPORT.md)、[实验手册](PHASE_24_EXPERIMENTS.md)。没有对真实精度、真实速度、硬件兼容性或其他 OS 的桌面交互做出结论。
- 不自动合并，不发布 Release，不进入下一阶段。
