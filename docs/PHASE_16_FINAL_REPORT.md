# Phase 16 交付报告

本报告记录本地实现与回归验证。最终远端 CI、审查及合并状态以 GitHub 上的本阶段 PR 为准。

Phase 16 将推理框架选择、虚拟软件登记和资源诊断整合到现有离线部署工作台。基线是 Phase 15 PR #18 合入后的 `5f5b769a8244770aae11c384163619be379bb906`；交付分支 `codex/phase-16-inference-frameworks`。

## 范围

- 4 个可以运行离线模拟的候选：llama.cpp、Ollama、vLLM、SGLang；新增 vLLM 合成 KV 块规则和 SGLang 合成 Token 池及预算规则。前两者继续使用旧规则。
- 2 个仅预检候选：TensorRT-LLM、DeepInfer。预检不改变现有部署和账本，也不开放应用、Run 或 Step。DeepInfer 的两个只读参考组合与当前拓扑诊断分开。所有参考版本、规则、限制、上游对应关系和未知项见[框架架构](architecture/INFERENCE_FRAMEWORKS.md)。
- 在现有工作台闭合：候选 → 虚拟 OS 登记 → 4497 Token 对照 → 容量反查与修复 → 项目、轨迹保存重开及只读隔离重放。JSON、受限 Shell、双方案、批量计划与报告使用同一组资源规则。
- 旧项目 1–3 与旧轨迹 1–2 维持原规则；项目 4、轨迹 3、计划与报告 2 可保存 Phase 16 结果。新轨迹回放重算并校验。相异新规则保留原始值，但不生成冒充同口径的报告差值。[格式说明](architecture/PROJECT_MIGRATION_AND_REPLAY.md)。

## 复核

[26 项验收索引](PHASE_16_EXPERIMENTS.md) · [本地测试和字节证据](PHASE_16_TEST_REPORT.md) · [最终分支 CI](https://github.com/Polarzen/llm-deployment-lab/actions/workflows/ci.yml?query=branch%3Acodex%2Fphase-16-inference-frameworks)

在最终分支 SHA 的 Windows 和 Ubuntu CI 成功、Windows 工件可定位、PR 审查反馈无阻断项前，不能判定交付 PASS。草稿 PR 为审查入口，不直接写 main，不自动合并，不创建 Release。

## 边界与后续

项目仍是本地离线仿真。不提供真实吞吐、延迟、性能排名或硬件可用保证。仍无权重、真实推理和训练、模型网络请求、宿主执行和设备探测功能；未新增 IPC 和依赖。MLA、MoE、混合注意力、分布式、多 GPU/NPU 调度和实际上游部署兼容性不在本阶段验证范围。可单独评估 MoE 总参数与激活参数拆分和 MLA 缓存表达；本阶段交付后停止，等待所有者审查。
