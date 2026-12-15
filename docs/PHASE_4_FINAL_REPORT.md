# Phase 4 交付报告 · Simulation

基线：main 8afa294dffd1aa044318a2c255f334de95ec91a0（Phase 3 PR #4）。开发分支：phase/4-offline-experiment-workflows。最新提交和 Windows / Ubuntu CI 的实际终态以本交付 PR 的 Checks 为准。Windows 截图在对应工作流的 windows-desktop-evidence 产物，不提交生成物。

## 交付内容

|任务|实现与复核入口|
|---|---|
|01 兼容和复用|Phase 4 测试报告的基线矩阵；v1/v2/v3 原件与轨迹回归|
|02 声明计划|src/sweep-plan.ts：独立格式、严格解析、模型校验，4 份可直接导入计划|
|03 隔离调度|src/sweep-run.ts / src/workspace.ts：相同的正向队列、原子分配，取消和无迟到写回|
|04 分析|src/sweep-run.ts / src/sweep-report.ts：真实模拟提交账本、未知、不足、故障、样本/证明分离|
|05 桌面|desktop/sweep-panel.tsx：表单、可滚表、进度、详情、受控应用、手动复跑|
|06 导出|desktop/sweep-files.cjs / src/sweep-report.ts：固定 IPC、脱敏 Markdown/JSON、写失败保护|
|07 实验|tests/phase4-*、examples/phase4.ts 和 4 份计划：14 点手算和独立 Workspace 对照，7 仅内存通过、7 显存不足|

R1：基线中外部 23 B 占用的 ID 可与合成候选冲突。仅在命名冲突时选择最小未占用的确定性后缀，保留原 owner 和账本；无冲突的历史 ID 不变。测试复核重放和 Stop 后外部账本一致。

R2：基线能导出但不能读取包含 1,000,000,001 的引擎命令轨迹。保存前用读入路径校验实际完整字节，不扩大旧上限，不静默丢轨迹；明确选择无轨迹时原配置仍可往返。

操作步骤、独立预期和逐项证据位置见 [实验手册](PHASE_4_EXPERIMENTS.md)；测试环境、静态/动态边界及照片索引见 [测试报告](PHASE_4_TEST_REPORT.md)。本期没有更改项目及轨迹格式、发布 Release 或实施下一阶段。依赖及锁文件未变。操作和计算均为离线模拟，不读取权重、不使用真实引擎、不探测硬件、不做系统级性能测量。Ubuntu 为核心验证，不代表 Linux 图形端验收。[Phase 5 候选 GOAL](roadmap/PHASE_5_GOAL.md) 仅供审查。
