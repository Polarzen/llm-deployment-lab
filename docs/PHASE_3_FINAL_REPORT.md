# Phase 3 交付报告

远端：[Polarzen/llm-deployment-lab](https://github.com/Polarzen/llm-deployment-lab)。开发分支 phase/3-resource-rules，基准是 Phase 2 PR #3 合并后的 main 98122f0e154e2e2b243ffe1627095dbb762ab1df；[基线 GitHub Actions](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49306641542)。Phase 3 提交、最终 CI 及证据包见该分支提交的 PR 检查页；仅在 Push、PR 与最新 SHA 的双平台 CI 全部得到验证后认定 PASS。仓库不提交截图二进制，证据由工作流上传。

|工作|实现与证据|
|---|---|
|01 基线与版本|保留历史资源规则和依赖；原版 v2 夹具及摘要；[规则登记](research/RESOURCE_EVIDENCE.md)|
|02 张量与容器|resource-evidence.ts、teaching-manifest.ts；四格式块、混合张量编辑、可保存的教学输入|
|03 K/V 布局|kv-layout.ts、resource-profile.ts、Lab、Workspace 与项目配置；权重、K、V 与两池分项相互独立|
|04 最大上下文|context-capacity.ts 与共享 resource-check.ts；同规则复算、边界及 Unknown、显式确认应用|
|05 配置与比较|resource-actions.ts、三入口、资源面板、只读诊断、保留故障生命周期和时间线|
|06 项目兼容|v1/v2 继续读取，v3 保存选用的规则和数字教学输入；新旧 trace 分开验证及重放|
|07 实验、验证和文档|[操作手册](PHASE_3_EXPERIMENTS.md)、[测试报告](PHASE_3_TEST_REPORT.md)、CI、独立算例及桌面证据|

[启动及从 8192 失败到 8472/8473 与压力恢复的流程](PHASE_3_EXPERIMENTS.md)。主要结果：候选双 Q8_0 不改变 8,000,000,000 B 的模拟权重，在固定 8192 下 K/V 和 GPU 需求均减少 503,316,480 B，模拟上限变为 8472。与真实模型文件大小、吞吐、设备能力无关。分场景继续支持规则来源与隔离重跑。

没有新增第三方依赖。无权重文件、真实引擎、GPU 探测、端口、外联或宿主命令。存储缺证据和真实后端继续 Unknown；未覆盖 Linux 桌面、驱动行为、真实性能或生产级硬件。详见 [安全边界](security/SAFETY_BOUNDARIES.md) 与 [兼容矩阵](architecture/PROJECT_MIGRATION_AND_REPLAY.md)。

[Phase 4 GOAL（只提交任务书，等待明确授权）](roadmap/PHASE_4_GOAL.md)。不自动合并或创建 Release。
