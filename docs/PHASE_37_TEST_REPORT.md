# Phase 37 · MoE 在线热度与重平衡验收记录

**PASS** · P37-01 至 P37-30 全部通过。修复提交 `9abd561`，最终受测提交 `a4b4391a2cec3b99590e9eb87c1c7bb23a48dabc`。[PR #48](https://github.com/Polarzen/llm-deployment-lab/pull/48) 已合并至 `main`，合并提交 `7667b39759877f23829893ec4d581b1b4a987644` 与人工受测提交的文件树一致。

[任务书及门槛](roadmap/PHASE_37_GOAL.zh-CN.md) · [操作与手算](PHASE_37_EXPERIMENTS.md) · [架构](architecture/EXPERT_REBALANCING.md) · [交付摘要](PHASE_37_FINAL_REPORT.md)

## 环境与复核

- [基线 2f5dd2d](https://github.com/Polarzen/llm-deployment-lab/commit/2f5dd2d6911a5e02f7dec23dc3390717530e05bf) 含 #45、#46、#47，[CI #223](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52049163399) 三项通过。独立工作树，教学分支保持不变。
- Windows 11 10.0.26300，Node 24.16.0，npm 11.13.0，Electron 45.7.0。[锁文件和原件摘要](evidence/phase37/baseline.json)记录了基线 576 项通过及 107 个生成工程。
- 在修复提交上运行 [`npm.cmd run check`](evidence/phase37/retest-9abd561/check.txt)，类型检查与 Biome 通过，625/625 测试通过，无跳过。Biome 报告 33 条警告。旧示例 32 个入口成功，Phase 28–36 的 107 个工程逐字节摘要与基线一致。Phase 35、36 实窗及 Phase 36 原生往返通过。
- `npm.cmd run example:phase37` 对照 [37 个参考工程](../examples/phase37-reference/) 完成独立断言、重新生成、读取和复算。可用 `node examples/phase37.ts --reference` 在专用工作树重新生成参考件。[样本摘要](evidence/phase37/retest-9abd561/examples.json)含各例字节、SHA-256、耗时、四列总步和切换次数。逐批证据由该入口输出到 `dist/phase37/`。
- 在干净应用提交上设置 `P37_SHA` 后重新构建并运行两个实窗入口。[自动窗口](evidence/phase37/retest-9abd561/windows.json)与[原生重启](evidence/phase37/retest-9abd561/native.json)分别保留真实点击、窗口、键盘、两进程、原件和复算证据。`desktop:smoke:rebalance-restart` 与 production 共用同一入口。人工入口没有纳入无人值守 CI。

## P0 对照

下表的“通过”指本地有对应证据。旧版桌面全套矩阵和不同操作系统的结果须另查远端 CI。自动诊断中的计时单位为毫秒，仿真时间按步计。

|编号|核对项目与实测结论|结果|
|---|---|---|
|P37-01|基线、旧档、旧算例及旧工具核对见上节，原件摘要差异 0|通过|
|P37-02|从 LB05 引入仅主份、手动或物化自动表。空白、当前来源预览和取消不反写|通过|
|P37-03|物理归属、模型和层表兼容性、卡序与显存按原来源检查。错误身份和跨模型流量拒绝|通过|
|P37-04|RB01 单次拆分第 3 批，修改副本、换序、重复、删除，原第 4 批保持。先预检缺方向，再检 Ctx|通过|
|P37-05|模板、批数、位置、覆盖、单行选择、参数上下界及越界负测，最大表可定位至第 32 批|通过|
|P37-06|单批手动和物化自动表与旧均衡列一致，零预算回到 EP。新单层诊断单独核对|通过|
|P37-07|逐步累计分派、计算和交付。部分位置的实际贡献保留，故障批对窗口贡献为 0|通过|
|P37-08|RB02 出窗 E0 减 128，变长批占比 10%/40%，覆盖前四项 33/32/127/128。连续无效两批清空 W=2|通过|
|P37-09|RB09 工作量每层 18/12，I=1.2，12000 命中而 12001 不命中。LB09 两种拓扑均衡列均为 1152|通过|
|P37-10|静态、绝对周期、阈值和保护分别判断。末批无候选，RB04 末批仍结算前次动作|通过|
|P37-11|从主表重建，平局、容量、预算、冷专家均核对。换热点组新增和移除各 1,600,000,000 B|通过|
|P37-12|RB01 边界 3、4 按预期批准，C 的第一选择换到 R1，第二选择仍在 R0。总步 7936/6656/6016/6656|通过|
|P37-13|RB03 二十批为 27520/20480/19840/21760。阈值列后续分段首次适应为第 7、12、17 批，每次 2560 步持平|通过|
|P37-14|RB04 阈值换表 6 次，回测各 +640，次批事后各 −640，整段相对静态 −1920|通过|
|P37-15|RB05 保护列边界 2、5 批准，3 连续不足、4 冷却，合计 8576。μ=4166 与 4167 各自正确|通过|
|P37-16|RB06 同批 1152→1344 触发收益拒绝。快链路保护总步 4096，带宽 6554 时零收益不切|通过|
|P37-17|RB07 差 1 B 拒绝两行，补 1 B 后 A 在 384 步交付，余下三行于 1184 步交付。常驻少 1 B 时仅能放一份|通过|
|P37-18|RB08 步 14 为 8/0/0，步 16 为 8/1/0、实发 32768 B。同步双故障和轮次提交边界通过|通过|
|P37-19|RB10 两种后缀的四批前缀一致。缺方向变体仅阈值列次批受阻，无总排名|通过|
|P37-20|工作量、表差、窗口、方向、资源和累计耗时守恒。回测和事后结果均不增加实际时间|通过|
|P37-21|RB12 慢快四批 51,541,458,944 与 14,434,304 步。跨 2³² 可跳转，末包差 1 B，最大窗口 262,144|通过|
|P37-22|最大表八批满窗每位专家 1024。参考工程慢/快/最大表为 50,803 / 46,438 / 477,368 B。取消后重跑及独立复算通过。见修复复测|通过|
|P37-23|RB01 选择到回送、RB02 出窗到贡献、RB04 负收益到批准均可追踪并返回|通过|
|P37-24|暂停、继续、回退、停止、重新运行与取消复核，不发布半份比较或重复提交。动作序列见窗口证据。见修复复测|通过|
|P37-25|旧版工程 v1–v16 升降、配置与记录独立、旧绑定约束、报告 v5 和摘要 v3 回归通过|通过|
|P37-26|UTF‑8 总量与深度边界、错链、非法记录、方向忙时 6→5 拒绝。取消另存与失败不覆盖原文件。见修复复测|通过|
|P37-27|RB01 合法并列观察保存 4、复算 3，定位到静态列 worstBatch。两条记录去除配置后仍可复算。见修复复测|通过|
|P37-28|RB11 原生另存取消、成功、重开未复核、旧 LB/EP 与两条新记录复算、慢网重跑及降版原件一致|通过|
|P37-29|四组自动窗口与 32 个截面通过。最终版真实 Windows 125% 缩放及微软拼音「热度实验」均通过，详见人工复验|通过|
|P37-30|[PR #48](https://github.com/Polarzen/llm-deployment-lab/pull/48) 已合并。[CI #227](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52221480128) 三项成功，两份 Windows 工件可追溯|通过|

## 最终版人工复验（a4b4391）

2026-12-28 在干净工作树重新构建并运行两个正式入口。[脱敏记录](evidence/phase37/manual-a4b4391/manual.json)包含受测版本、原始记录摘要、关键可信事件、窗口指标与截图摘要。未收录拼写过程、无关按键或本机路径。

- **真实 Windows 125%。** 系统比例与 DPR 均为 1.25，页面缩放 100%，未强制倍率。四个观察点的目标窗口为 1040×760 DIP，实测 1042×762 DIP，像素尺寸 1303×953，每轴误差均在 ±2 DIP 内，根页无横向溢出。[RB04 事后差额](evidence/phase37/manual-a4b4391/p37-real-rb04-after-1040-760-1.png)为 −640 步，可追踪至第 2 批的批准依据，再[返回损失位置并恢复焦点](evidence/phase37/manual-a4b4391/p37-real-rb04-return.png)。RB12 可查看[第 32 批 G7](evidence/phase37/manual-a4b4391/p37-real-rb12-batches-1040-760-1.png)、[末项选择 R8/1/256/4](evidence/phase37/manual-a4b4391/p37-real-rb12-grid-last-choice-1042-762-1.png)及[还差 1 B 的末包](evidence/phase37/manual-a4b4391/p37-real-rb12-last-packet-1042-762-1.png)。
- **微软拼音。** 进程 51052 捕获可信组合开始、组合中按 Enter、再次组合、中文输入及 Tab 移焦。组合期间没有触发操作，明确收录前仍为一条记录。随后手动收录和确认各一次。[保存前](evidence/phase37/manual-a4b4391/p37-ime-before.png)两条记录分别为「RB01 reference」和「热度实验」。原生另存 398,674 B 后，[进程 9432 重开](evidence/phase37/manual-a4b4391/p37-ime-reopened.png)仍只有这两条记录，均从未复核变为复算一致。降版后字节数和 SHA-256 与原件一致。

## 旧版人工验收（c26426d）

以下记录仅对应旧提交，保留供追溯。

[脱敏记录与截图摘要](evidence/phase37/manual-c26426d/manual.json)保留原始记录的 SHA-256、窗口指标、关键可信事件及其顺序，省略输入法拼写、无关按键和本机路径。

- **系统缩放。** Windows 显示缩放 125%，页面 100%，DPR 1.25，未强制倍率。四个观察点的目标窗口为 1040×760 DIP，实测 1042×762 DIP，均在每轴 ±2 DIP 内，无根页横向溢出。核对 [RB04 事后损失](evidence/phase37/manual-c26426d/p37-real-rb04-after-1040-760-1.png)、[RB12 选择末项](evidence/phase37/manual-c26426d/p37-real-rb12-grid-last-choice-1042-762-1.png)和[末包](evidence/phase37/manual-c26426d/p37-real-rb12-last-packet-1042-762-1.png)。
- **微软拼音。** 进程 15696 记录到可信组合开始、组合中的 Enter、再次组合、中文输入与 Tab 移焦。组合期间没有触发收录或确认，随后手动收录、确认各一次。另存 398,674 B，[进程 49624 重开](evidence/phase37/manual-c26426d/p37-ime-reopened.png)后仅有「RB01 reference」和「热度实验」。两条均由未复核变为复算一致。

## 远端检查

[CI #227](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52221480128) 对应最终头 `a4b4391`，Ubuntu、Windows 全量、Windows 调度专项均成功。已核对 [windows-desktop-evidence](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52221480128/artifacts/18019829238) 和 [windows-scheduling-evidence](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52221480128/artifacts/18020941451) 的 SHA-256 与 ZIP 完整性。调度专项受测的 GitHub 临时合并提交 `8897331`、最终头与实际合并提交的文件树一致。

[CI #225](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52218564740) 在 RB12 取消按钮移位时停止，[CI #226](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52220001763) 在来源预览关闭后出现焦点竞争。测试脚本分别增加了首批暂停和焦点返回检查。两次修正均未修改应用代码。以下为旧版检查记录。

[CI #224](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52117735467) 对应 `c26426d`。Ubuntu、Windows 全量和 Windows 调度专项均成功。工件为 [windows-desktop-evidence](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52117735467/artifacts/17980257029) 和 [windows-scheduling-evidence](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52117735467/artifacts/17979412768)。该运行不覆盖本地修复与复测提交。

## 修复复测

受测版本 `9abd561`。本节的时间均为本机实测，模拟步数按案例规则计算。

|项目|修复和验收结果|
|---|---|
|P37-22 长观察|坐标定位和步级观察复用事件调度器，分段让出界面线程。点击「取消观察」或按 Esc 可取消。RB12 实窗在跳往全程步 51,541,458,935 时按 Esc，仍显示第 4 批结算和 51,541,458,944 步，四列总量保持不变。重试可读到 3,145,727 / 3,145,728 B，下一事件到达 51,541,458,936。异步定位与观察取消后，重跑与同步结果逐项一致。|
|P37-24 取消重跑|RB01 已完成后执行下一批，首批暂停时四列均显示前缀 896 步，收录禁用。点击取消后恢复 7936 / 6656 / 6016 / 6656 步，可再次收录，历史条数未变。RB12 最大表首次取消仍清空未完成前缀。|
|P37-26 物理方向|按请求归属、专家实际持有卡及可达链路约束本地与远端向量数量，区分已交付和中断贡献。RB01 成对反转两条方向时，记录读取和主进程校验函数均拒绝。|
|P37-27 显存峰值|在每个接纳时刻检查常驻量及同时在卡的请求占用，同步结束的请求先释放。只报常驻量或漏报一条并发请求均遭拒绝，同步释放再接纳的合法工程可打开。合法并列观察仍能打开并由复算定位差异。|

[新增自动测试结果](evidence/phase37/retest-9abd561/check.txt) · [实窗取消、重试与窗口矩阵](evidence/phase37/retest-9abd561/windows.json) · [原生另存与复算](evidence/phase37/retest-9abd561/native.json) · [复算差异](evidence/phase37/retest-9abd561/p37-native-legal-difference.png)

## 旧版问题与复现条件

以下结论针对 `c26426d`，与 GitHub 正式审批分开记录。

- **P37-22。** RB12 跳至批末回送前 1 B 时，结果视图同步调用 `observeRebalance`。本机重放约 100 ms，预排的零延时回调在返回后才执行。长观察期间无法取消。已有取消计时针对比较任务。
- **P37-24。** 按代码路径，RB01 完整运行后再次执行下一批，首批暂停时取消，启动和取消逻辑都会清空结果。应恢复上一份完整比较。此路径待实窗复测。
- **P37-26、P37-27。** 对 RB01 静态列分别做两次独立的内存变更。将第 3 批方向编号从 `[1, 2]` 改为 `[0, 3]`，保持包数、字节和忙时不变，分发与回送均反向。另一次将第 1 批 Rank 0 峰值改成常驻量 4,800,065,536 B，清空峰值请求集合。仅请求 A 即要求至少 4,800,614,400 B。两种数据均通过主进程使用的校验函数并能重新编码，独立复算才发现方向应为 1、峰值应为 4,801,163,264 B。按任务书第 10.3 节，打开时即应拒绝两种数据。

## 复测与复现步骤

- 初次集成修复了工程验证导出类型、迟到的模块接线和新增诊断字段与旧版断言的差异。对照测试仍完整核对旧指标。修正故障负测的中断时刻，确保测试先产生已交付贡献和未交付工作，再检查伪造的物理份计数。
- 实窗首轮遇到窗口贡献定位和重复控件标识，后续区分了编辑与结果区、执行下一批与局部步字段。负值按界面实际的数学负号断言。复测包含全过程与窗口滚动，未跳过失败位置。
- 在受测代码上执行 `$env:P37_SHA = (git rev-parse HEAD).Trim()` 并运行 `npm.cmd run desktop:build`。若使用后续纯证据提交，记录实际受测 SHA 和与上次应用代码的差异。
- 手动将 Windows 系统缩放设为 125%，页面 100%，执行 `npm.cmd run desktop:smoke:rebalance-real-scale`。需无强制倍率，系统比例和 DPR 各为 1.25，窗口 1040×760 DIP 每轴误差不超过 2，RB04 和 RB12 末项可读，无根页横向溢出。
- 执行 `npm.cmd run desktop:smoke:rebalance-ime`。用微软拼音在第二条记录名输入「热度实验」，组合中按 Enter，再选词并用 Tab 移焦。此时仍只有一条记录。手动收录并确认各一次，独立重开后应恰有两条且中文名正确。检查可信组合事件与无误操作证据。
