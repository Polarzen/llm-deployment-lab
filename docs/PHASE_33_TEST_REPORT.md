# Phase 33 · 张量并行验收记录

[任务书](roadmap/PHASE_33_GOAL.zh-CN.md) · [逐例操作与预期](PHASE_33_EXPERIMENTS.md) · [规则与公式](architecture/TENSOR_PARALLELISM.md) · [交付结论](PHASE_33_FINAL_REPORT.md)

## 环境与证据

开发从 Phase 32 合并点 `3ace565b99ba6ba1455d5319ab718287fce64220` 开始，交付前快进到 [main 74ab554](https://github.com/Polarzen/llm-deployment-lab/commit/74ab554eabce2d3e3ff095f2b8b69e69a6f12bc0)。新增的主线内容包括教程入口及 Windows 分隔条测试，Phase 33 没有修改教程。[主线 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51541848926) 只证明基线。

Windows 10.0.26300，Node 24.16.0，npm 11.13，Electron 45.7.0。锁文件安装后执行 `npm.cmd run check`，类型检查、Biome 和 453 项测试通过，0 失败、0 跳过。另执行基础 example 及 CI 中列出的全部编号示例。独立导出开发起点的代码并运行 Phase 29–32，当前四份示例的 JSON 输出分别与原输出一致。旧版完整桌面回归由 Windows 两个 CI 作业执行，见交付报告的检查入口。

以下用 S、R、T、F、U、N 代指可直接复核的断言和实窗记录。表中数值为本次结果。预期来自任务书第 7 节以及测试中独立列出的常量。所有运行都是离线模拟，步号无物理时间含义。

- S 为 [来源与账单测试](../tests/tensor-source.test.ts)，R 为 [环与向量测试](../tests/tensor-ring.test.ts)，T 为 [时钟测试](../tests/tensor-scheduling.test.ts)，F 为 [工程测试](../tests/tensor-record.test.ts)。
- [示例生成与独立断言](../examples/phase33.ts) 可用 `npm.cmd run example:phase33` 重放。仓库的 [合成工程](../examples/phase33-reference/) 含原始成员、方向、账单、关键观察和紧凑证据。用 JSON 查看 `tensor.records[].expected[].observations` 可核对每条边。TP02 算术演示由界面单独重置，不随工程持久化。
- U 为 [Electron 实窗脚本](../desktop/tensor-smoke.cjs)，先运行 `npm.cmd run desktop:build`，再运行 `npm.cmd run desktop:smoke:tensor`。实际窗口使用指针及 Chromium 输入事件，受控文件路径由测试提供。
- N 为 [常规入口脚本](../desktop/tensor-production.cjs)，运行 `npm.cmd run desktop:smoke:tensor-production`。它通过 `npm.cmd run desktop` 的独立进程和系统对话框验证交接。`desktop:smoke:tensor-restart` 调用同一流程。复核动作由键盘自动化发起。

## P0 逐项核对

|编号|用例及本次结果|证据|
|---|---|---|
|P33-01|PP02 串行/流水 68/50，PP06 34/34，PP09 68/50，PP10 均为 8,560,640。29–32 示例保持一致|[PP 测试](../tests/pipeline-scheduling.test.ts)、F|
|P33-02|原生入口复制单机、集群、流水线，四卡按顺序取 1/2/4 前缀，H1 和 H2 的 gpu-0 独立，拒绝同一物理卡重复参与|S、U TP05、N|
|P33-03|缺框架、OS 归属错误、失效 LOADS、模型定义冲突、引擎残留分配均拒绝。失败后原工作区快照不变|S|
|P33-04|TP01 双卡 Wq 每卡 4096×2048，Wo 每卡 2048×4096，Wdown 每卡 3328×4096。首卡查询头 [0,16)、KV 头 [0,4)|S、U|
|P33-05|TP07 F=6658 时四卡余 2，另两列 1024/640。缺必要方向只影响相应列，负预算和不支持的模型在捕获时拒绝|S、R、U|
|P33-06|TP01 注意力 1,342,177,280，门控前馈 2,617,245,696，可分 3,959,422,976，复制 40,577,024。全组权重依次 8,000,000,000 / 8,081,154,048 / 8,243,462,144 B|S、U|
|P33-07|每槽 KV 131072/65536/32768 B，激活 8192 B，临时块 0/4096/2048 B|S|
|P33-08|TP06 单卡差 3,705,032,704 B，双卡 640 步。压力 32768 B 通过，32769 B 差 1 B，双卡首峰只含权重|S、T、U|
|P33-09|vLLM 对齐 3888 槽，每卡差 425984 B。按节点检查原所有者和存储，未知文件费用保持未知|S|
|P33-10|TP02 双卡各归约到 [11,22]、[33,44]，四卡逐轮贡献来源无重复|R、U|
|P33-11|All-Gather 两卡按编号拼为 [1,2,10,12]，带负数和零的向量也按序拼接|R、U|
|P33-12|All-Reduce 双卡均为 [11,22,33,44]，四卡均为 [28,32,36,40]，24 次发送共 48 B|R、U、N|
|P33-13|TP03 首层两段边界 8/9/10、18/19/20，单卡零集合，双卡与四卡各 64 次|T、U|
|P33-14|交付 1024/640/640，通信占比 0/20/60%，相对单卡加速 1/1.6/1.6，效率 100/80/40%|T、U|
|P33-15|TP04 慢卡使另一卡等待 512 步，组计算 1024、通信 128，终态 1152|T、U|
|P33-16|同为 1152，慢方向每轮 5 步，计算 512、通信 640。反向先完成仍等待屏障|R、T、U|
|P33-17|TP05 交错顺序 1792 步，分组后 1024。总发送均 3,145,728 B，跨机从 3,145,728 降到 1,572,864 B|R、T、U|
|P33-18|TP06 超限请求到达即拒绝，C 等待 639 步。同一组无重叠试放，故障与结束均不改写源资源|S、T|
|P33-19|TP08 第 10 步离线，已发 2048 B，整轮与集合完成数均为 0|T、U|
|P33-20|同一步先结算完成，离线截断等待和服务，不涉及该成员的列继续运行|T|
|P33-21|检查有效和丢弃输出、消息、方向、Rank 首峰及等待。无可比成功基线时不产生加速比|T、S|
|P33-22|从 TP05 的共享方向追到两条逻辑边和实际起止步，TP10 从绝对步反查最后一个输出与轮次|U、N|
|P33-23|TP10 四卡终态 51,924,992，4096 次集合、24,576 轮、98,304 次发送共 201,326,592 B。终态前 1 步末轮已发 8188 B，尚未完成。工程 15,924 B|T、U、[TP10](../examples/phase33-reference/TP10.llmlab)|
|P33-24|MAX 取消后无可收录结果，重跑成功。编辑使旧结果失效，复算可独立取消，重开后不继承旧会话|S、T、F、U、N|
|P33-25|配置与历史可单独存在，清空按旧规则保存。1 MiB 边界、重复键和深度受检。MAX 参考文件 30,063 B，实窗收录文件 29,298 B，受控写入失败保留原标记|F、U、N|
|P33-26|TP09 复核两份历史，方向累计量、时间与块号的合法差异能定位。非法时钟、重复发送者及超出实际区间发送容量的字节在打开时拒绝；TP08 中断载荷 1 B 边界另有回归|F、N、[TP09](../examples/phase33-reference/TP09.llmlab)|
|P33-27|预览 Escape 后输出长度仍为 2，确认后恢复 1，保留当前带宽 1024 B/步，四卡重跑 2560 步|N|
|P33-28|v13→12→11→10→9→8 保留旧记录。v5 批量绑定及报告不含 TP 私有数据，旧版代表工程及摘要由全量测试覆盖|F、N、[批量回归](../tests/multi-gpu-sweep.test.ts)|
|P33-29|四组自动窗口、长名称、键盘、真实系统 125% 和微软拼音组合输入均通过|U、N、[人工验收](#p33-29-人工验收)|
|P33-30|手册、架构、参考工程、实窗脚本和验收索引齐备。[草稿 PR #40](https://github.com/Polarzen/llm-deployment-lab/pull/40) 已交付，最终提交与工件见 [Checks](https://github.com/Polarzen/llm-deployment-lab/pull/40/checks)|[交付报告](PHASE_33_FINAL_REPORT.md)|

## P33-26 合并前复核（2026-12-25）

在原草稿候选 `9977e64` 复现：TP09 的 TP05 双卡首轮 H1→H2，原传输区间 [8,11)，带宽 2048 B/步、固定延迟 1 步、已发送 4096 B。把传输终止步单独改为 9 或 10 时，最多可分别发送 0 或 2048 B，原解析器仍接受完整 4096 B 的记录。显式复算发现差异，但打开时未拒绝非法载荷。

读取观察记录时，新增逐边实际区间的上限：`max(0, end - start - latency) × bandwidth`，并保留原块长与状态校验。新增 TP09 终止步 9/10 拒绝、11 接受并复算一致；TP08 中断的 1025 B 拒绝、1023 B 合法差异可复核，纯延迟区间 1 B 拒绝而 0 B 可打开。原时间差异测试改为所有观察区间统一平移，保持时长及方向顺序，不用非法载荷冒充可复核差异。

独立 Linux 副本（Node 24.24.0）执行 `npm run check`，类型检查、Biome 和 454/454 项测试通过；`npm run example:phase33` 的 TP01–TP10 与 MAX 全通过，生成的参考工程未发生字节变化。

既有 Windows 实窗、系统缩放与微软拼音证据对应下述原受测提交，保持原件；本次修复候选的自动化检查以 [PR #40 最新检查](https://github.com/Polarzen/llm-deployment-lab/pull/40/checks) 为准。

## Windows 实测与复测

本地运行时使用待提交的应用代码，随后提交为 [259ca5a](https://github.com/Polarzen/llm-deployment-lab/commit/259ca5a0c0088ebc3fb5dbdc6308c6f85b784c3e)。该轮原始 JSON 的 sha 为空，保留原件。下方人工验收记录另含完整的受测提交号。远端作业通过 P33_SHA 标明受测合并快照。下载检查工件时以对应运行页为准。

- [窗口与算例 JSON](evidence/phase33/259ca5a/p33-tensor-ui.json) 对应 [1380×900](evidence/phase33/259ca5a/p33-1380-900-1.png)、[1040×760](evidence/phase33/259ca5a/p33-1040-760-1.png)、[1040×760 页面 125%](evidence/phase33/259ca5a/p33-1040-760-1.25.png)、[960×680](evidence/phase33/259ca5a/p33-960-680-1.png)。强制设备比例 1，四组实测 DIP 与目标相同，无 Win32 取整偏差，无根页横向溢出。实际桌面窗口 DPI 144，对应系统 150%。
- [原生交接 JSON](evidence/phase33/259ca5a/p33-native-34784.json) 记录进程 34784 → 22236。用 PP09 副本验证三种来源、模型及 F、卡序、轮次与方向。流水线的 MLA/MoE 来源显示不适用。保留 TP05 的卡序和两份历史，取消另存无文件，再保存 126,009 B。新进程打开后空闲、两条均未复核，逐条复算一致。确认载入只换请求和故障，重跑未改写原文件。[另存前](evidence/phase33/259ca5a/p33-native-before.png) · [重开后](evidence/phase33/259ca5a/p33-native-reopened.png)
- 受控写入失败与原生取消分开实测。U 将目标指向已有同名目录，写入报错，目录内的原始标记完整。N 使用系统对话框取消，之后成功另存，并核对旧 v12 原件和新 v13 内容。
- 首次运行发现工具栏遮挡保存菜单。为 TP 面板建立独立层叠上下文后，保存可点击。编辑倍率时，捕获阶段失效处理可能使新值还原，改为在变更冒泡时处理，TP04 两种 1152 步原因均已复测。复算断言改成逐条检查历史状态，避免把顶栏提示重复计数。用 Enter 展开互连，再通过 Tab 进入带宽字段。
- 独立复查发现贴近最大安全整数时，单卡试放总量溢出会提前终止双卡。已分别验证权重和运行开销，并以剩余容量计算缺口。回归结果为单卡差 19 B，双卡各峰值 9,007,199,254,740,976 B，正常交付。

### P33-29 人工验收

**通过。** 2026-12-24 在 Windows 10.0.26300 上复核 [受测提交 0977530](https://github.com/Polarzen/llm-deployment-lab/commit/0977530bbeb4e3bab7741f29fdd85f8f7063b2d3)。两份 JSON 的 `sha` 均与该提交一致，`pass` 均为 `true`。以下证据来自两次独立运行。

|项目|操作与实测结果|证据|
|---|---|---|
|真实系统缩放|将 Windows 调到 125%，运行 `.\node_modules\.bin\electron.cmd desktop/tensor-smoke.cjs --p33-real-scale`。设备比例未强制，页面缩放 100%，显示比例与 DPR 均为 1.25。目标 1040×760 DIP，实测 1039×759 DIP，两轴各差 1 DIP，在允许的 ±2 DIP 内。外窗 1300×950 像素，根页无横向溢出。TP01–TP10 与 MAX 全部通过。|[窗口记录](evidence/phase33/0977530/p33-real-scale.json) · [三列对照](evidence/phase33/0977530/p33-1040-760-1-real.png)|
|微软拼音|运行 `npm.cmd run desktop:smoke:tensor-ime`，在记录名框使用微软拼音。首次组合中按 Enter 得到拼音字母，未误收录。全选重输并选词后得到「实验」，按 Tab 移出焦点。日志记录了可信的组合开始、组合期间的 Enter、中文输入和 Tab。显式收录前只有一条历史，收录后共两条。|[输入事件和键盘记录](evidence/phase33/0977530/p33-native-50048.json) · [中文记录](evidence/phase33/0977530/p33-manual-ime.png)|
|原生交接|进程 50048 取消另存后未创建目标文件，再通过系统对话框保存 125,952 B 的 v13 工程。进程 17740 重开后空闲、两条记录均未复核，分别复算一致。取消预览后焦点归位，确认载入保留当前带宽，四卡重跑 2560 步。|[保存前](evidence/phase33/0977530/p33-native-before.png) · [重开与重跑](evidence/phase33/0977530/p33-native-reopened.png)|

缩放脚本的 `osImeTested` 为 `false`，该次只验证窗口与实验操作。微软拼音由第二次原生流程验证，`osImeTested` 和 `nativeDialogs` 均为 `true`。
