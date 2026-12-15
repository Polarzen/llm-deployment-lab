# Phase 8 交付报告 · 微调资源仿真

基线为 Phase 7 PR #8 的 main 合并提交 `a5be4d3a2d108efc3b01a7062a7304230cb85741`，该基线 [Windows / Ubuntu CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49475954529) 成功；本次另以独立提交 `cff6f7b5207cbe9ba00cd929f6b9ea62b4a99fb4` 保留教学模块移除和复核证据。开发分支 `codex/phase-8-adapter-memory`；前置移除未合入 main 时以 `codex/remove-classroom` 作为 PR 基线。最终提交、远端双平台终态和证据制品列在 Phase 8 PR，不在仓库文档预填状态。

## 首次打开

在 Windows 项目目录启动 Electron，点「微调资源 · Simulation」。默认单虚拟 GPU 8 GiB，系统预留 512 MiB。两侧都是 6,815,744 个可训练参数；左 LoRA 差额 −4,465,369,088 B，右 QLoRA 合成 4-bit 差额 +3,596,083,200 B。右侧 s=4096、b=4 时逐层保存超出 162,013,184 B；改每四层分段重计算后，在当前假设下余 2,656,559,104 B。边界查询从 3/4 变为 11/12（通过/失败）。把前反向额外工作区设为「未知」，完整峰值和差额立即退为 Unknown，只显示已知下界及原因。

## 方法、回归与边界

- 两套合成几何，七类投影与连续层选区。参数、编码、元数据和补齐槽位是规则内的精确整数；百分比不参与预算。
- 适配器、梯度、独立 FP32 主副本及两份优化器状态是显式条件分项。激活、反量化和额外工作区按两阶段生命周期取最大；互斥缓冲不累加，缺项不填 0。
- 旧部署、已存项目和轨迹、批量、报告复核与采样保留原入口与兼容范围。早期采样构造边界按 GOAL 第 2.2 节另留待办，Phase 8 不依赖这些算法、不作为本阶段新功能。
- 无外部模型、真实训练/推理、硬件探测、宿主执行、后台服务、数据集、性能或质量预测。Ubuntu 只验证核心和示例。
- [分项规则](architecture/ADAPTER_MEMORY.md) · [20 项验收](PHASE_8_EXPERIMENTS.md) · [测试与限制](PHASE_8_TEST_REPORT.md) · [Phase 9 候选任务](roadmap/PHASE_9_GOAL.md)。完成后仅供所有者审查，不自动合并或开始下一阶段。
