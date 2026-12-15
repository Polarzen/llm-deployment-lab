# Phase 5 交付 · 离线报告复核

仓库 Polarzen/llm-deployment-lab。基线 499722461a67cfa23d4091a85cdf8678353b7b5e（合入 Phase 4 PR #5）。独立开发分支 phase/5-offline-report-review，对 main 提交独立 PR 并留待所有者审查。最终提交、远端 CI 和证据包以该 PR 为准。

1. 保留原 v1 导出、项目 v1–v3、轨迹 v1–v2、原计划域；固定的两份 Phase 4 完整样本按字节验证。新增摘要有自己的 kind/version。
2. 只读验证结构、算术、条目、模型几何、池账本、已支持规则和可复核的声明边界。五种旧读取器缺口独立变异定位。
3. 只按同轴显式取值对齐，分别报告采样覆盖、执行状态和可比字段。对比采用右减左，不用历史源内差额。
4. 用受验证的固定条件、预算和需求解释每行。零、Unknown、未运行及稀疏样本分别处理；不以别名断言模型身份。
5. 三项本地教学：一字节阈值、稀疏样本证明、模型与资源上限。反馈由同一核心对两份具体输入计算。
6. 真实 Electron 独立复核视图、受控只读导入、受限脱敏 JSON / Markdown 保存，不发起模拟和原项目动作。
7. 新增 [16 项验收与起步操作](PHASE_5_EXPERIMENTS.md)、[测试与截图索引](PHASE_5_TEST_REPORT.md)、[比较契约](architecture/REPORT_COMPARISON.md)及最新头 Windows/Ubuntu 流程。

最短演示：构建并启动桌面，点「报告复核 · Simulation」，选 pressure-left.json 与 pressure-right.json，选 8472，检查同样的 8,589,922,304 B 需求对应左侧 0 B 余量与右侧 −1 B 余量。交换检查反号，预览并另存任一种摘要。

范围：报告是模拟证据；无法证明报告真实性、原始文件身份、硬件性能、实际后端支持或没有观察到的唯一成因。保留离线边界，不发布 Release，不自动合并。仅提供 [Phase 6 候选 GOAL](roadmap/PHASE_6_GOAL.md)，未开始下一阶段。
