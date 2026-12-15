# Phase 7 交付报告 · sampling-lab-v1

基线 Phase 6 PR #7 合并提交 0084937249ed2cdcc3d2d10fa61dd96a19a7c68f，树 690252aa7df8cd2cc6eddc7754fbf7dec644d317，合并后 Windows 和 Ubuntu 均成功。独立分支 codex/phase-7-sampling-lab。最终 SHA、PR、双平台实际 CI 和证据包以该 PR 最新头为准。

## 首次演示

Windows 运行 npm.cmd run desktop:build 再 npm.cmd run desktop，进入「采样实验室 · Simulation」，初始天气场景 Seed 1000。点击「同步采样」，u=0.6236203999724239；左温度 1.00 时云的区间结束于 0.50，抽到雨；右温度 0.50 时结束于 16/22，抽到云。两侧最高概率项仍是云。点「为什么」检视实际分数、CDF 和选择。重置可重现；重复采样不会改变生成轨迹。

## 交付

1. src/sampling-scenarios.ts：天气、重复、有限转移故事三份内置合成数据。
2. src/sampling.ts：整数刻度、稳定 softmax、重复惩罚、温度、贪心、严格先 K 后 P、熵、CDF。
3. 同文件：左右独立 uint32 流，单步状态、EOS、长度停止、不可变回看数据。桌面控制独立计时并清理过期回调。
4. 按 ID 对照、共享种子、差值和首变化、只冻结当前分布的有放回重复抽样。
5. desktop/sampling-panel.tsx：独立工作视图、参数、概率、区间与 u、时间线、频数、详情、复现设置。没有新增文件导入、IPC、网络、宿主进程或模型能力。
6. examples/phase7.ts 与 tests/sampling.test.ts：A–F、独立整数与数值参考。
7. desktop/sampling-smoke.cjs、Windows / Ubuntu CI、旧项目及输入报告写保护回归。见 [P7-01 至 P7-20](PHASE_7_EXPERIMENTS.md) 与 [分层测试记录](PHASE_7_TEST_REPORT.md)。

## 限制与停止

数值是确定规则下的合成结果与有限抽样观测，不是实际模型行为、真实速度、显存或质量。Ubuntu 覆盖核心例与测试，不主张 Linux GUI。保留 [采样规则和证据边界](architecture/TOKEN_SAMPLING.md)。[Phase 8 候选](roadmap/PHASE_8_GOAL.md) 是 LoRA / QLoRA 的条件性资源仿真提案，未实施。此交付停在独立 PR，等所有者审查。
