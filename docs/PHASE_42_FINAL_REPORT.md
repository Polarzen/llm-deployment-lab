# Phase 42 · 流水线切点与微批窗口联合搜索交付报告

**本机自动与人工验收均通过。** 本文记录证据归档时的 PARTIAL 状态。归档后 P42-30 的远端验收和最终结论见 [PR #54](https://github.com/Polarzen/llm-deployment-lab/pull/54)。

[中文任务书](roadmap/PHASE_42_GOAL.zh-CN.md) · [实验手册](PHASE_42_EXPERIMENTS.md) · [架构](architecture/PIPELINE_CUT_WINDOW_SEARCH.md) · [逐项验收](PHASE_42_TEST_REPORT.md) · [证据索引](evidence/phase42/README.md)

## 使用与结果

从「实验工具 → 专家并行 → TP+PP+EP 混合推理 → 联合搜索」载入 JW01。独立流水的基准 (1,2) 为 446 步、2,512 B。只改切点到 (2,2) 为 384 步、1,744 B，只改窗口到 (1,4) 为 409 步、2,800 B，联合调整到 (2,4) 为 316 步、1,968 B。四格分别节省 62、37、130 步，交互项为 +31 步。联合方案比基准少用 544 B，完工步数比值为 1.41。手算矩阵、旧单维入口与逐格手工比较一致。逻辑步和峰值字节用于给定合成输入的离线教学比较。

JW01 独立流水的 (2,3) 与 (2,2) 同为 384 步，多用 112 B，因而被 (2,2) 支配。前者的 C 提前 68 步交付。推荐峰值上限设为 1,744 B 后选 (2,2)，保留完整前沿。JW04 则展示按窗口重新分批的非单调性：c=2 时，w=2、4 的 R1 各缺 112 B，w=1、3 可行。JW09 在 316 步的故障与交付同刻仍有两列完整交付，JW10 提前一步后全部中断。

12 个主例和八个变体共 20 份来源、330 个坐标、990 个列结果，汇总为 675 完成、156 受阻、159 中断，三列共 60 组决策。领域测试对照旧 `searchCuts` 和手工 `compareTriple`，并使用固定数值和逐对支配关系核对结果。 [JW 清单](../examples/phase42-reference/summary.json)

## 规模与兼容

JW12 为 16 层、8 行、120 格、360 个完整列结果，每项交付 64 次。基准 (8,8) 的串行／独立流水／共享流水为 32,128／17,904／17,880 步，峰值均为 38,704 B。独立流水前沿为 (8,2)、(8,4)、(8,8)。同步搜索实测 6,325 ms，全量检查中的同例为 8,623 ms。全表保留紧凑摘要和容量数据，完整轨迹按需展开，最多常驻一个坐标的三条轨迹。20 份样例生成共 17,683 ms，其中 JW12 工程为 65,706 B。

排程规则沿用 `triple-v1`，固定窗口规则沿用 `cut-search-v1`，联合规则为 `cut-window-v1`。显式收录才将工程写为 v22，每份工程最多两条完整联合记录。领域回归在 CS01 副本上收录两条最大搜索，拒绝第三条，并核对与 CS01 v21、TR11 v20、TE11 v19 的原字节恢复。复算以冻结来源与保留偏好独立运行，合法偏差定位到 (2,2) 独立流水的累计排队，存 109、算 108。49 TE、15 TR、20 CS、20 JW 共 104 份参考工程及四套清单的生成结果均逐字节一致。

## 受测版本与交付证据

|项目|实际状态|
|---|---|
|开发起点|远端 `main` 的 `c3efbcef1abdd77113797c54bb406b413e1de5d0`，PR #53 已合入；CI #241 与 #242 三项通过|
|本期分支|`codex/phase-42-cut-window-search`|
|实现头、人工受测头、归档头|实现与自动受测头 `950cb112dbe7927a340ca43815fba0e054579bab`。人工受测头 `8cfec5d4cdb075f69e02287827b007f408f867ef`，归档头见 [PR #54](https://github.com/Polarzen/llm-deployment-lab/pull/54)|
|本机全量|Windows NT 10.0.26300.0、Node v24.16.0、npm 11.13.0、Electron 45.7.0。基线 736 项、本期初轮 753 项、补充两条审查回归后 755 项通过，四阶段例程生成复测通过|
|失败与复测|首轮 schannel 远端握手失败，改用 OpenSSL 后核实主线；Phase 39 示例在提取共用逻辑时首轮失败，复跑通过；`check` 的 TS2322 与 Biome 格式中止均已修复。实窗发现同向前包按钮点击事件过期，已同步捕获焦点并复测筛选恢复|
|自动实窗、独立原生重启|正式四组 Windows 矩阵、取消另存、不同 PID 重开、两条复算、原件与降版及构建摘要全部核验通过。Phase 25 和 39–41 旧入口回归通过。见[自动验收摘要](evidence/phase42/local-automation.json)|
|两项真人记录|真实 Windows 125% 四次 F8 及返回、微软拼音「联合实验」均通过。首次拼音候选顺序校验失败，独立复测通过。归档[两份报告、九张原图、保存与降版工程](evidence/phase42/8cfec5d/manifest.json)|
|本期 PR 与远端交付|[草稿 CI #243](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52998378376) 三项通过，两个工件已核验。归档后最终头的三项 CI 和两份 ZIP 另见 [PR #54](https://github.com/Polarzen/llm-deployment-lab/pull/54)|

[逐项验收](PHASE_42_TEST_REPORT.md)列出 30 项判据及证据入口。上期基线可查 [PR #53](https://github.com/Polarzen/llm-deployment-lab/pull/53) · [CI #241](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52938616464) · [CI #242](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52941472356)
