# Phase 29 · 交付报告

**功能与验收证据：通过。** 已验证代码候选 `e8850fc158f9e60bcf33135f85a2182d3212f3d3` 的本地领域回归、Windows 真实窗口、原生操作及真实中文输入均成功，且远端三项 CI 全绿。本次归档提交只新增脱敏验收记录和报告，最终 PR head 的双平台检查仍须确认成功后才能宣布整个阶段 PASS。独立草稿 PR 保留供所有者审查，不自动合并或进入 Phase 30。

## 版本与交付

- 基线 main：`f67a2e008cb079bb3d697fd5e2d9a541a2e2982d`（Phase 28 PR #33，合入后 CI 三项通过）。
- 分支：`codex/phase-29-multi-gpu-sweeps`；[草稿 PR #34](https://github.com/Polarzen/llm-deployment-lab/pull/34)。归档提交的最终 SHA 以 PR head 为准。
- 已验证候选：`e8850fc158f9e60bcf33135f85a2182d3212f3d3`，[CI 50998735948](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50998735948) Ubuntu 全量、Windows 全量、Windows 调度均成功；[Windows 桌面证据](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50998735948/artifacts/17521324877)、[Windows 调度证据](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50998735948/artifacts/17520863894) 均属于该 SHA。最终归档提交的检查及工件可从 [PR Checks](https://github.com/Polarzen/llm-deployment-lab/pull/34/checks) 查阅。
- 新组合计划 v5、完整报告 v5、比较摘要 v3；工程 v1–v9、既有轨迹与历史调度格式保留。独立候选通过正式 Workspace Run 执行，失败零新增分配。

## 用户操作

进入「实验工作台 → 批量实验 → 多 GPU 方案对比」，读取正式多卡来源，编辑 C/P/有序层分片候选或导入计划，显式预览后运行。筛选与排序不改变全量报告；固定左右坐标并对照逐卡、RAM、存储与负载证据。定位可行坐标后预览并确认应用到当前可写场景 B，手动 Run/Stop。导出 JSON/Markdown；另存工程和计划供原工程持有者独立重开复做。独立报告复核仅只读，不能写回部署。

## 正确性与实证

B01 12 点中 8 通过、4 失败；8192×2 时仅 20/12 通过，同一条件 17/15 与 20/12 的卡间需求差为 ±951,326,592 B。B02 精确比值与并列；B03 4500/4501，1 B 压力；B04 RAM 后缀、存储 F 边界；B05 满载失败而短队列仍可完成 9，另一个分片完成 7；B06 框架差异和整段不适用；B07 完成 5 后取消余 7，基线外单独处理；B08 冻结 A、明确确认 B；B09 共同 2 / 并集 4、1 B 相消篡改拒绝；B10 原生 v8/v9 交接。64 点/4 卡/32 请求的紧凑 JSON 为 368819 B，小于 1 MiB；额外基线至多一次。候选按有序设备 ID 与分片、原索引确定，准确核对资源分项，不将合成量视作真实硬件测量。

## 验收与兼容

- 静态与领域：`npm run check` 350/350，本阶段新增 18 条领域测试；B01–B10 可通过 `npm run example:phase29` 重复生成。
- Windows 本机真实窗口及四尺寸（页面矩阵使用受控设备比例和页面缩放，非真实 OS 125%）：[实窗证据](evidence/phase29/850b0e0/p29-ui.json)、[截图](evidence/phase29/850b0e0/p29-b01-1040-1.25.png)。
- 原生文件交接及独立重开：真实 Win32 取消/保存、报告及工程，三个进程 42500→43532→7964；v8 12 坐标对照差为零，v9 保留两条历史且重做报告相同。[原生证据](evidence/phase29/850b0e0/p29-native.json)。
- 真实 Windows 微软拼音：2026-12-22 16:03 后在已验证代码候选启动生产入口，进程 47704；用户真实输入“实验”，可信 compositionstart、insertCompositionText、Tab，脚本观察焦点离开并返回原输入，后续键盘路径/原生报告导出通过。首次超时为历史失败，本轮复测成功。[人工验收证据](evidence/phase29/e8850fc/p29-keyboard-ime-47704.json)。
- 详细 P29-01–30、实际 SHA、环境、限制、历史失败与复测见 [测试报告](PHASE_29_TEST_REPORT.md)；合成操作说明见 [实验手册](PHASE_29_EXPERIMENTS.md) 和 [任务书](roadmap/PHASE_29_GOAL.zh-CN.md)。

只可共享脱敏报告和合成样例，原工程/计划由其所有者保留。报告不用于推断真实推理、训练、吞吐、硬件性能或物理部署保证。禁止自动合并、发布或启动下一阶段。

## 合并前独立审查补验（2026-12-22）

发现未进入资源检查的拒绝行在主表显示“不足卡：无”，GPU 不可用行与已知不足混淆，检查范围未直接展示。修复提交 `766470d097d808cc4ed811204513df548b60abd0` 分开未运行、未检查/Unknown、不可用卡与已知负余量，并直接显示检查范围和队列完成数。用 B07 拒绝行、B04 不可用卡及中途取消行新增真实窗口回归，完整 `npm run check`、合成样例、Windows Electron 页面复测均成功；[审查修订实窗证据](evidence/phase29/766470d/p29-ui.json)。本次未改变原生输入/文件交接逻辑；真实拼音证据仍为已标识的 e8850fc 实测，不冒称本次重做。最终归档提交的 CI 以 PR #34 Checks 为准。
