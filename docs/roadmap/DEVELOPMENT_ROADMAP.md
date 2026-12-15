# 开发路线

|阶段|交付边界|离开条件|
|---|---|---|
|0 基础验证|离线 CLI、合成目录、确定性容量与事件|[POC 和测试证据](../PHASE_0_TEST_REPORT.md) 可复现，PR 由所有者审查|
|1 单机实验工作区|Windows 桌面、类型化画布、共享 Shell、事件检查和项目恢复|按[完整 GOAL](PHASE_1_GOAL.md) 验证离线工作流与隔离|
|2 离线对照实验|资源证据、引擎版本矩阵、受限虚拟配置、五类故障、A/B 与确定性重放|按 [Phase 2 实验](../PHASE_2_EXPERIMENTS.md) 验收 E01–E12，Windows/Ubuntu CI 通过并提交独立 PR|
|3 资源规则|分块编码、KV 布局和容量边界|[交付报告](../PHASE_3_FINAL_REPORT.md)|
|4 批量实验|离线单变量计划、批量执行、只读报告|[交付报告](../PHASE_4_FINAL_REPORT.md)|
|5 报告复核|按共同取值对齐、差异分析、脱敏摘要|[操作与验收](../PHASE_5_EXPERIMENTS.md)|
|6 报告校验增强|保留固定模型几何校验、诊断一致性、单侧证据和输入写保护|[报告复核契约](../architecture/REPORT_COMPARISON.md)|
|7 采样实验室|合成 Token 分布、采样对照与轨迹复现|[操作与验收](../PHASE_7_EXPERIMENTS.md) · [交付报告](../PHASE_7_FINAL_REPORT.md)|

## 下一阶段

[Phase 8 候选](PHASE_8_GOAL.md)聚焦 LoRA 与 QLoRA 微调资源仿真。各阶段保持离线，不加载模型权重，不执行真实训练、推理或宿主命令。
