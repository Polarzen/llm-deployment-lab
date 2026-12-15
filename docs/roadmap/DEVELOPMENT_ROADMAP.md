# 开发路线

|阶段|交付边界|离开条件|
|---|---|---|
|0 基础验证|离线 CLI、合成目录、确定性容量与事件|[POC 和测试证据](../PHASE_0_TEST_REPORT.md) 可复现，PR 由所有者审查|
|1 单机实验工作区|Windows 桌面、类型化画布、共享 Shell、事件检查和项目恢复|按[完整 GOAL](PHASE_1_GOAL.md) 验证离线工作流与隔离|
|2 离线对照实验|资源证据、引擎版本矩阵、受限虚拟配置、五类故障、A/B 与确定性重放|按 [Phase 2 实验](../PHASE_2_EXPERIMENTS.md) 验收 E01–E12，Windows/Ubuntu CI 通过并提交独立 PR|
|3 资源扩展（提案）|[候选 GOAL](PHASE_3_GOAL.md)：更细的离线证据和缓存边界|需单独授权，按证据验证，缺证据保持 Unknown|

后续阶段按实测需求评估多机、多卡、Linux 和 macOS。各阶段保持无权重、无推理、无宿主命令。当前任务止于提交 Phase 2 独立 PR 并验证 CI。Phase 3 需要另行授权。

## Phase 3 / Phase 4

Phase 3 资源规则和验证以 [交付报告](../PHASE_3_FINAL_REPORT.md) 为准。Phase 4 仅有 [待审 GOAL](PHASE_4_GOAL.md)，必须在 Phase 3 合并审查及所有者授权之后才启动。

## Phase 4 delivery and Phase 5 candidate

Phase 3 was accepted and merged through PR #4. Phase 4 implements the offline single-axis workflow, report export and real desktop verification described in [Phase 4 delivery](../PHASE_4_FINAL_REPORT.md). The Phase 4 pull request is kept for owner review and is not automatically merged. [Phase 5](PHASE_5_GOAL.md) is a candidate, not an active implementation.

## Phase 5 离线报告复核

从 Phase 4 合并基线 4997224 开发。Phase 5 报告验证、对照、教学及摘要另走独立 PR，等待审查；Phase 6 仅提供候选 GOAL。

## Phase 6：可携带离线课堂练习

Phase 6 的实现与检验见 [教师与学生手册](../PHASE_6_CLASSROOM_GUIDE.md)、[验收矩阵](../PHASE_6_EXPERIMENTS.md) 和 [交付报告](../PHASE_6_FINAL_REPORT.md)。该阶段以独立 PR 交付，由所有者审查。Phase 7 仅候选，不据路线图启动开发。

## Phase 7：独立采样实验室

Phase 6 已由 PR #7 合入 main。所有者选择 [推理参数调优与 Token 采样可视化](PHASE_7_GOAL.zh-CN.md) 作为 Phase 7。原 [教师独立复算候选](PHASE_7_GOAL.md) 保留为历史提案，不进入排期。Phase 8 仅有 [LoRA / QLoRA 资源仿真候选](PHASE_8_GOAL.md)，未开始实施。
