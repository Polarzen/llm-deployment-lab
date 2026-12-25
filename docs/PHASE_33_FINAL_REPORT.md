# Phase 33 · 张量并行与集合通信交付报告

此前候选的真实系统 125% 与微软拼音两项均已补齐。合并前独立复核发现 P33-26 的历史传输区间载荷边界，已补充修复和回归；最新候选是否通过须以当前 CI 为准。[草稿 PR #40](https://github.com/Polarzen/llm-deployment-lab/pull/40) 保持草稿，等待所有者审查。

## 交付版本

- 开发起点为 Phase 32 PR #37 的合并提交 `3ace565`。提交前已快进至包含 PR #38、#39 的主线 `74ab554`，独立分支为 `codex/phase-33-tensor-parallelism`。
- [应用及自动化提交 259ca5a](https://github.com/Polarzen/llm-deployment-lab/commit/259ca5a0c0088ebc3fb5dbdc6308c6f85b784c3e) 通过本地检查、示例、Windows 窗口矩阵和双进程原生保存重开。[测试报告](PHASE_33_TEST_REPORT.md) 逐项列出 P33-01 至 P33-30、复测结果和证据。[本地实窗工件](evidence/phase33/259ca5a/) 含未改写的窗口记录和截图。
- [受测提交 0977530](https://github.com/Polarzen/llm-deployment-lab/commit/0977530bbeb4e3bab7741f29fdd85f8f7063b2d3) 的 [CI 3/3 通过](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51581800895)。同一版本在真实 Windows 125% 下显示 1039×759 DIP，无横向溢出。微软拼音组合期间按 Enter 未误收录，最终以「实验」保存，另一进程重新打开并复算两份历史。[人工验收记录与截图](PHASE_33_TEST_REPORT.md#p33-29-人工验收)
- 归档提交只更新两份报告和六份证据。归档后的最终 SHA、Ubuntu、Windows 全量、Windows 调度专项结果及两份 Windows 工件见 [PR #40 最新检查](https://github.com/Polarzen/llm-deployment-lab/pull/40/checks)。其中 `windows-scheduling-evidence` 包含 TP 专项记录和参考工程。

## 合并前补充修复

2026-12-25：修复 P33-26 文件打开时未核算逐边实际传输时长的问题。完整和中断载荷都不得超出扣除延迟后的带宽容量；合法差异继续由显式复算报告。复现、边界测试及新旧验收证据的区分见 [P33-26 复核记录](PHASE_33_TEST_REPORT.md#p33-26-合并前复核2026-12-25)。修复未修改模型、调度规则、桌面交互或工程格式。

## 从一个向量到一次故障

1. 进入「实验工具 → 张量并行 · Simulation」。在「集合通信演示」选择 TP02 双卡原例，单步跟踪块 0 和块 1。先各自得到 [11,22] 与 [33,44]，再按 Rank 收集。原题含 20、30、40，故提供只读原例，手动输入仍限制在 −16 至 16。
2. 复制单机、集群或流水线来源，或在「设备与切分」选择 TP03。核对模型与 F、成员顺序、倍率和有向互连，运行对照。双卡和四卡各用 640 步。四卡少算 256 步，又多用 256 步通信。展开矩阵和账单可见切分参数与复制参数，以及 KV、激活与每卡缓冲。
3. TP04 分别改变倍率、单向带宽和延迟，比较同为 1152 步的两种等待。TP05 将 Rank 2 上移，跨机字节减半，交付从 1792 提前到 1024。选物理方向查看两条逻辑边的发送顺序。TP06 追加 1 B 压力观察整组拒绝，TP07 观察只有部分候选可用。
4. TP08 令一张卡在第 10 步离线，实发 2048 B，整轮未提交。TP10 可跳至最后交付前一步。用「保留当前配置」和「收录完整比较」分别保存编辑条件与历史，再从「工程」另存。重新打开 [TP09](../examples/phase33-reference/TP09.llmlab) 后逐条独立复算，预览并载入请求与故障。具体输入与指标分母见 [实验手册](PHASE_33_EXPERIMENTS.md) 和 [架构说明](architecture/TENSOR_PARALLELISM.md)。

## 适用范围

只模拟 FP16、MHA/GQA 的单组离线解码与同步环。逻辑步不能换算为实际吞吐。未接入真实 GPU、权重、网络、NCCL 或 CUDA。仅在有 TP 数据时写入 v13，TP 归档版本为 1，仍限 1 MiB。删除 TP 数据后依据当前内容选择旧格式，原 PP、集群、路由、调度历史和多卡批量数据独立。新版工程不能在旧客户端直接打开，建议另存副本。
