# Phase 2 交付报告

**状态：待 PR 检查。** 验收以已验证的本地结果与实际 CI 为准；两者不可互代。分支 `phase/2-offline-experiments`；基线 Phase 1 是 `13cf0f54246bdd13baab6b7d1ca452d20e3f90d2`。本阶段只提交独立 PR，不合并、不发布、不启动 Phase 3。

| 任务 | 交付边界 |
| --- | --- |
| 01 资源证据 | 结构输入、编码载荷、文件、驻留权重/KV 与预算分开；合成算例可重复。无实测标定。 |
| 02 引擎和来源 | 两个固定参考版本、严格分类与字段来源；不是对真实引擎兼容性的认证。 |
| 03 配置编辑 | 虚拟 JSON/Modelfile 的保存、校验、预览、确认、取消，错误原子拒绝。 |
| 04 故障 | 五类按同一队列注入、组合顺序、受控恢复、不自动重跑。 |
| 05 时间线 | 逻辑分步与过滤、可选轨迹、显式隔离复算和首差。 |
| 06 项目 | schema v1/v2，原拓扑迁移、严格校验，重开不恢复运行时。 |
| 07 A/B | 场景分别保存、A 冻结、配置/结果/字节差/终态对照，B 可预览修复。 |

- [启动与 E01–E12 操作](PHASE_2_EXPERIMENTS.md)
- [测试命令、证据与限制](PHASE_2_TEST_REPORT.md)
- [估算规则](architecture/RESOURCE_ESTIMATION.md)、[资源证据来源](research/RESOURCE_EVIDENCE.md)、[版本矩阵](research/ENGINE_VERSION_MATRIX.md)
- [迁移与重放](architecture/PROJECT_MIGRATION_AND_REPLAY.md)、[运行安全边界](security/SAFETY_BOUNDARIES.md)
- [下一阶段候选 GOAL](roadmap/PHASE_3_GOAL.md)，尚未启动。

已知限制：无真实性能指标或经独立测量的估算；未验证真实运行时驱动、GPU 后端或部署兼容性。Q4_0/Q8_0 是离线编码证据练习，不作为运行时驻留精度选项。Ollama Modelfile 仅覆盖受限的虚拟 FROM 与 num_ctx。
