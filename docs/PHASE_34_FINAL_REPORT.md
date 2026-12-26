# Phase 34 · TP+PP 混合并行交付报告

**本地自动检查和 P34-29 两项人工验收均通过。** 应用提交为 [b6a4597](https://github.com/Polarzen/llm-deployment-lab/commit/b6a4597e928c1e2c2998ea94d5f87e4787a633cf)，人工受测提交为 [fd6509e](https://github.com/Polarzen/llm-deployment-lab/commit/fd6509ea692a6e4237dd1a1467ab8a1294fefde5)。[PR #41](https://github.com/Polarzen/llm-deployment-lab/pull/41) 已合入 main（ce3b39b）。P34-30 的最终结果按该 PR 最新提交的 [三项检查](https://github.com/Polarzen/llm-deployment-lab/pull/41/checks) 和两份 Windows 工件核对。

[任务书](roadmap/PHASE_34_GOAL.zh-CN.md) · [逐项验收](PHASE_34_TEST_REPORT.md) · [实验指南](PHASE_34_EXPERIMENTS.md) · [架构](architecture/HYBRID_PARALLELISM.md) · [分支检查](https://github.com/Polarzen/llm-deployment-lab/actions/workflows/ci.yml?query=branch%3Acodex%2Fphase-34-hybrid-parallelism)

## 交付范围

从已合并 Phase 33 的 `main@04d5338` 建立 `codex/phase-34-hybrid-parallelism`，原教学工作树独立。首次文档提交归档自动证据。本次归档仅更新报告并补齐人工验收证据。分支交付不直接修改主线。

1. 进入「实验工具 → 混合并行 · Simulation」，选择 HP03 或从空白、单机、集群、PP、TP 建立独立草稿。调整阶段、Rank、倍率、方向和窗口。逐卡查看 Wq 至 Wdown、复制项、KV、缓冲和试放费用。
2. 两机四卡运行同源四列。窗口 1 与 2 首条均在 652 交付，整批 1304 与 972，相同硬件下少 332 逻辑步。纯 TP 与纯 PP 的整批为 2048 与 1291。更多卡只比较两种混合窗口。
3. 用 HP06 回查第 14 步前向与段内集合的同向争用，用 HP10 观察移交与故障顺序。按逻辑坐标定位消息，按步检查已发送字节。只模拟解码，逐 Rank 发送完整向量及 4 B 反馈是教学约定。
4. 从 [HP11](../examples/phase34-reference/HP11.llmlab) 打开历史，主动复算，预览后只替换请求与故障。配置或历史入档才升级 v14。全部移除后按实际内容决定旧版本。没有放宽 1 MiB 上限或写入真实模型、远端地址及系统凭据。

## 本地交接与证据

- [基线](evidence/phase34/baseline.json) 与 [503 项测试及矩阵](PHASE_34_TEST_REPORT.md) 记录旧功能兼容、临界值、事件表、历史边界和失败复测。
- [自动窗口](evidence/phase34/automatic.json) 覆盖 12 组主场景。长时钟与快方向各 786752 次发送，所存实窗工程为 40622 B 和 38915 B。长时钟首次运行并展开约 1.93 秒，末轮定位约 0.46 秒。256 层十六卡工程 70971 B。以上仅代表本机本次记录。
- [原生交接](evidence/phase34/native.json) 的进程 9468 和 5280 验证了取消、另存、独立重开、历史未复核、两条复算、载入取消及确认。另存工程 179180 B。原件未改变。
- [工作台截图](evidence/phase34/p34-1380-900-1.png) · [页面缩放](evidence/phase34/p34-1040-760-1.25.png) · [方向争用](evidence/phase34/p34-hp06-contention.png) · [末轮定位](evidence/phase34/p34-hp12-last-round.png) · [重开后重跑](evidence/phase34/p34-native-reopened.png)。完整自动截图与生成工程由工作流的 `windows-desktop-evidence` 和 `windows-scheduling-evidence` 收集。
- 人工受测版本的 [Simulation #205](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51787522384) 三项成功。人工证据归档后另行触发 CI，归档提交号、对应运行与工件链接见 [PR #41 验收状态](https://github.com/Polarzen/llm-deployment-lab/pull/41)。

## P34-29 人工验收

[实测明细与截图](PHASE_34_TEST_REPORT.md#p34-29-人工验收) 记录了真实系统缩放和原生输入。系统 125%、页面 100% 时，实际 1042×762 DIP，符合每轴 ±2 DIP 的容差，根页无横向溢出。微软拼音组合中的 Enter 未误收录，Tab 离开后显式收录一次「混合实验」。进程 40404 另存，进程 43184 重开，两个历史结果复算一致。

### 复测步骤

在受测分支根目录运行以下准备命令，保留当前提交和系统环境记录。

```powershell
$env:P34_SHA = (git rev-parse HEAD).Trim()
npm.cmd run desktop:build
```

1. 将运行窗口所在显示器的 **Windows 系统缩放** 设为 125%，页面保持 100%。执行 `npm.cmd run desktop:smoke:hybrid-real-scale`。检查 `dist/desktop-smoke/p34-real-scale.json` 的实际窗口为 1040×760 DIP，每轴误差最多 2 DIP，显示比例和 DPR 均为 1.25，页面比例为 1，未强制设备比例，根页无横向溢出。完成后可恢复原系统设置。
2. 执行 `npm.cmd run desktop:smoke:hybrid-ime`。等待终端显示 `P34 MANUAL IME READY`，在已选中的名称框中使用微软拼音。组合过程中按一次 Enter。若 Enter 上屏的是字母，按 Ctrl+A 后重新输入并选词，最终名称为「混合实验」，按 Tab。90 秒内完成，不粘贴。脚本检查可信组合输入、Enter 和 Tab，确认未误收录，随后显式收录只增加一条，并完成独立重开。核对同目录 `p34-native-<进程号>.json` 的 `osImeTested`、`pass` 及截图。

后续如有新提交，须按最新提交核对 CI。保持草稿，不自动合并或启动下一阶段。

## 合并后 P34-26 校验修复

独立修复 HP06 历史方向占用的逐消息取整下界；拒绝物理不可能的 21 步记录，保留 22 步原始工程及 23 步合法差异的复算行为。详见[复核与回归](PHASE_34_TEST_REPORT.md#p34-26-合并后复核物理方向逐消息取整)。此前真实系统缩放、微软拼音及原生重启证据仍对应原人工受测提交；本次修复不修改 UI 或其交互。
