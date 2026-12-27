# 来源、版本与复核记录

[回课程首页](README.md)

## 当前版本和边界

2026-12-26 更新：课程当前程序基线为 [main 26f4ad0](https://github.com/Polarzen/llm-deployment-lab/commit/26f4ad05433348d12670ab1fc86a833ae912a186)，包含 Phase 33–35。00–24 保留历史合成算例；25–28 为本次新增课程。下方 2026-12-24 内容保留为旧版核对记录。最新工程格式见[附录](appendix-file-versions.md)。

## 2026-12-24 对应版本和边界

2026-12-24（北京时间）核对的基线为 [3ace565b99ba6ba1455d5319ab718287fce64220](https://github.com/Polarzen/llm-deployment-lab/commit/3ace565b99ba6ba1455d5319ab718287fce64220)，即 Phase 32 已合入的 main（PR #37；合入前为候选分支 `codex/phase-32-pipeline-parallelism` @ 8b47716）。Windows 桌面入口为 `npm.cmd run desktop`；纸笔路径不要求操作系统或软件。

- **00–14 章**的基础实验行为沿用 Phase 25 的合成单机实验（[6539ba0](https://github.com/Polarzen/llm-deployment-lab/commit/6539ba0d816d83e66c662a238b093714f5472259)）及更早阶段的文档与 CI 工件。本版只做版本与限制更新，**没有重新执行 Windows 实窗**。
- **15–22 章**按 Phase 26–31 的 docs（各 `PHASE_*_EXPERIMENTS.md`、`docs/architecture/*.md`、GOAL 预期）与源码、测试交叉核对；**没有声称新的 Windows 实窗复做**。
- **23 章**基于 Phase 32 的 `docs/PHASE_32_EXPERIMENTS.md`、`docs/architecture/PIPELINE_PARALLELISM.md` 与源码/测试；Phase 32 已合并为 main 3ace565，合入前候选提交 8b47716 与合入后的文件树一致（`git diff 8b47716 origin/main` 为空）。
- **24 章**是综合实践，纸笔或基于前述已核对算例。

运行期保持离线：不读取真实权重、不探测硬件、不访问真实模型服务。工程从 Phase 26 起可以「保存实验」并写入 v7 外层；Phase 27–31 依次增加显式分片（v8）、多卡调度（v9）、路由（v10）、集群配置与历史（v11）；Phase 32 的流水线对应 v12（已并入 main 3ace565）。复算要用户主动触发（各章的「按原条件复算」或独立重算），不会自动执行，也不恢复活动分配。

## 按章区分资料和结果

|章节|版本内材料|结果与证据类型|
|---|---|---|
|00–02|[主线 README](../README.md)、[工作台 W01](../docs/PHASE_25_EXPERIMENTS.md)|沿用 Phase 25 的 Windows 工件 phase25-current.json：原生应用里正式 4096 的 GPU 新增 8,536,870,912 B；未应用草稿的路径及失败截图已核对。第 01 章切词与概率是课程构造案例；版本与入口字样按 3ace565 更新|
|03–05、14 基础|[资源算例](../docs/PHASE_2_EXPERIMENTS.md)、[修复手册](../docs/PHASE_24_EXPERIMENTS.md)|沿用旧版整数账单纸笔核算与 Windows phase24-results.json：8192 缺 483,807,232 B、31 层缺 200,252,800 B、30 层实际 GPU/RAM 分别新增 8,506,632,960 / 567,108,864 B；不要从时序或账单推断真实速度。第 14 章基础题与之同算例|
|06–07|[工作台 W03/W06 与其他路径](../docs/PHASE_25_EXPERIMENTS.md)|沿用旧版 Windows phase25-blank-results.json（缺 LOADS、OS 登记、6 条连边）与 phase25-production.json（原生开存、重开空闲、A/B 正式值）；没有把独立测试当成学习者从头走完整章。第 07 章已按 Phase 26 补充保存与复算说明，证据未重做|
|08|[框架的约束](../docs/PHASE_16_EXPERIMENTS.md)、[架构布局](../docs/PHASE_17_EXPERIMENTS.md)|沿用旧版按基线源规则核算同权重下的 KV 与 16 槽对齐；Windows 框架与架构工件用于抽查|
|09–11、14 进阶|[请求调度](../docs/architecture/REQUEST_SCHEDULING.md)、[README 调度示例](../README.md)、[PHASE_19–22 手册](../docs/PHASE_19_EXPERIMENTS.md)|沿用旧版 Windows phase19/20/21/22-results.json 抽查：完成步 6/4、B 首输出 6/3、输入 18/10；步与字节不等价于实测秒和显存。Phase 26 起可保存这些对照，见第 15 章|
|12–13|[采样实验](../docs/PHASE_7_EXPERIMENTS.md)、[微调资源](../docs/PHASE_8_EXPERIMENTS.md)|沿用基线公开算例／合成账单，见分章答案；不读取真实模型、不做真实训练|
|15|[PHASE_26_EXPERIMENTS](../docs/PHASE_26_EXPERIMENTS.md)、[PROJECT_MIGRATION_AND_REPLAY](../docs/architecture/PROJECT_MIGRATION_AND_REPLAY.md)|按 E01–E08 的合成算例与工程 v7 规则核对：完成步 6/4、7/5、10/7；峰值 8,000,442,368 B 与少 1 B 分别得到 7 和 9；记录最多 8 条、整个文件 1 MiB UTF-8、JSON 深度 20 与架构文档、源码一致。未新做实窗|
|16|[PHASE_27_EXPERIMENTS](../docs/PHASE_27_EXPERIMENTS.md)、[MULTI_GPU_SHARDING](../docs/architecture/MULTI_GPU_SHARDING.md)|按 M01–M10 的合成算例核对：16/16 均分每卡 4,536,870,912 B；8/4 GiB 在 16/16 时第二张缺 241,903,616 B、17/15 余 41,650,816 B；显式绑定、逐卡预算与 v8 规则按文档和源码交叉核对。未新做实窗|
|17|[PHASE_28_EXPERIMENTS](../docs/PHASE_28_EXPERIMENTS.md)、[REQUEST_SCHEDULING](../docs/architecture/REQUEST_SCHEDULING.md)|按 Q01–Q10 的合成算例核对：固定／连续完成 6/4，T=4 整段／分块完成 7/5，冷态／复用输入 18/10、完成 10/7；逐卡预算、等待与 v9 记录规则按文档和源码核对。未新做实窗|
|18|[PHASE_29_EXPERIMENTS](../docs/PHASE_29_EXPERIMENTS.md)、[OFFLINE_EXPERIMENT_PLANS](../docs/architecture/OFFLINE_EXPERIMENT_PLANS.md)、[EXPERIMENT_REPORTS](../docs/architecture/EXPERIMENT_REPORTS.md)|按 B01–B10 的合成算例核对：12 点 8 通过 4 失败；需求占比以单卡有效预算为分母，0 B 或未知不计算；.llmplan v5 最多 64 个组合，报告 v5 与摘要 v3 的对齐、脱敏规则按文档和源码核对。未新做实窗|
|19–20|[PHASE_30_EXPERIMENTS](../docs/PHASE_30_EXPERIMENTS.md)、[INSTANCE_ROUTING](../docs/architecture/INSTANCE_ROUTING.md)|按 R01–R10 的合成算例核对：三策略分流、共享池只扣一次、第一次中断可重排或重发一次；routing v1、最多 4 条记录、v10 的 priorSchemaVersion 规则按文档和源码核对。未新做实窗|
|21–22|[PHASE_31_EXPERIMENTS](../docs/PHASE_31_EXPERIMENTS.md)、[CLUSTER_SCHEDULING](../docs/architecture/CLUSTER_SCHEDULING.md)|按 C01–C10 的合成算例核对：T = L + ceil(4×Token / b)、四列策略、v11 配置与历史。**口径说明：**C04 的原 GOAL 手算回传为 [6,8)，架构说明单列更正为 C 实际回传 [7,9)、在 9 交付、返回等待 1 步；所有者已同意按该口径验收，原 GOAL 保留、差异单列。本课按架构说明。未新做实窗|
|23|[PHASE_32_EXPERIMENTS](../docs/PHASE_32_EXPERIMENTS.md)、[PIPELINE_PARALLELISM](../docs/architecture/PIPELINE_PARALLELISM.md)|Phase 32 已合并为 main 3ace565（合入前候选 8b47716，文件树一致）；PP01–PP10 为任务书独立预期，全是合成逻辑步，不是现实性能；v12 字段与限制按源码核对。未新做实窗|
|24|综合以上|纸笔或合成算例：基础部分用第03–05、09–11章，进阶用第16–22章；不新增实测数据|
|25|[Phase 33手册](../docs/PHASE_33_EXPERIMENTS.md)、[TP架构](../docs/architecture/TENSOR_PARALLELISM.md)|TP01/02/03/05/06/08/09：640/640、逐卡1B、v13；合成规则|
|26|[Phase 34手册](../docs/PHASE_34_EXPERIMENTS.md)、[混合架构](../docs/architecture/HYBRID_PARALLELISM.md)|HP02/03/05/06/09/10/11：652、1304/972、22步方向忙时、v14；含PR #42修复|
|27|[Phase 35手册](../docs/PHASE_35_EXPERIMENTS.md)、[EP架构](../docs/architecture/EXPERT_PARALLELISM.md)|EP01–12：权重与逐卡阈值、1536/896、逐包384步、v15；含PR #43修复|
|28|以上三章及各自工程参考样本|公平比较、控制变量、反证和新旧记录；不新增硬件性能证据|

## 旧版证据仍在但已归档

旧教材全文保留在 [docs/learning/zh-CN](../docs/learning/zh-CN/README.md)（main 内的旧路径）。旧版记录的 Phase 25 限制「当前版本不保存临时调度实验」已被 Phase 26 改写：现在比较后可「保存实验」收录到工程内存，再用「工程 → 保存 / 另存为」写出 v7 及以上外层；重开后在「实验工具 → 已保存实验」主动点「按原条件复算」。未收录的临时比较、未写盘的记录，或只有基础 v6 的文件仍然不保存——这一点没变。

旧版记录的同一提交（6539ba0）的 [Windows 与 Ubuntu CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50452267101) 与两个 Windows 工件仍是历史证据： [Windows 桌面工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50452267101/artifacts/17295512871)（SHA-256 `0d90077ae4492a338c35fb78483ccea66192f93890e13a16d84409df22496011`）、[Windows 调度工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50452267101/artifacts/17295236667)（SHA-256 `25da7c64945a5ad9467e90a4b582265f2317e9958ebe7f56d58a43911d015b5c`）。旧版还在教材 `97ced6e`、程序 `6539ba0` 上记录过一次 2026-12-20 的 Windows 实窗复做。以上都是旧版记录，本版没有重新下载或核验。

本课保留的 `assets/phase25-workbench.png`、`assets/phase25-context-failure.png` 仍按原图用于第 02、04 章，并明确标为 Phase 25 实窗；它们只说明当时的界面和读数，不能证明 Phase 26–32 的桌面行为。其余 SVG 是示意图。

## 2026-12-24 基线测试（当时实际运行）

2026-12-24，Node v24.16.0。合入前在 main 工作区（`c54fe0b`）运行 `node --test "tests/*.test.ts"` → 396 tests / 396 pass，在候选 worktree（`8b47716`）运行 → 417 tests / 417 pass；Phase 32 合入后（main `3ace565`）重新运行同一命令 → **417 tests / 417 pass**。这是单元／领域测试，不等于完整桌面人工验收；本版没有运行新的 Windows 实窗，也没有引用新的 CI 结果。

## 2026-12-24 P0 复核表

|检查|当前证据|判定|
|---|---|---|
|结构：文件范围|只改课程首页、答案目录、术语、排查、来源、两个附录；章节、答案、练习、图示由并行作者负责，未改 teach 之外文件|文档检查通过|
|结构：章节与答案索引|首页与答案目录列 00–24；标题与文件名按规范表；`05-repair`、`06-topology`、`07-reproduce` 等答案文件名与规范一致|文档检查通过|
|版本口径|00–14 沿用 Phase 25 合成单机行为；15–22 对应 Phase 26–31；23 对应 Phase 32（已并入 main 3ace565，合入前候选 8b47716）；24 综合|文档检查通过|
|工程版本|v1–v12、baseSchemaVersion / priorSchemaVersion / preClusterSchemaVersion / prePipelineSchemaVersion、记录与文件限制、回退规则已与架构文档及源码核对|文档检查通过|
|证据口径|旧版 Windows 实窗证据标注归档；新章按 Phase 26–32 文档、GOAL 与源码／测试交叉核对，未称为新实窗；C04 的 GOAL 与架构说明冲突已单列|文档检查通过|
|链接检查|首页、术语、排查、来源与附录间的相对链接，以及 docs 链接按 `teach/` 的相对路径核对|文档检查通过|
|基线测试|合入前 c54fe0b：396/396；8b47716：417/417；合入后 main 3ace565：417/417（Node v24.16.0）|基线测试通过（单元／领域，不等于桌面人工验收）|
|实窗与新手试读|本版未重做 Windows 实窗，未进行新手试读，也未实测学习用时|未进行新手试读、未重走 Windows 实窗|
|CI|没有编造或引用新的 CI 结果；旧版 CI 与工件只作归档|文档检查通过|

## 2026-12-24 合并前复核

独立复核教学分支 95b5ca3（基线主线 3ace565）。修正四个文件的末尾多余空行、工程限额表被说明文字打断的问题、CLI 阶段标题和命令缺号说明，并在根 README 增加新版课程入口，保留旧版归档入口。

- 25 章、25 份分章答案与独立答案索引均存在；相对链接及列出的 npm 脚本核对无缺项。
- Node v24.16.0 重跑完整领域测试，退出码 0；Phase 26–32 七组示例依次运行均成功，对照第 15–23 章的代表结果（包括 C04 返回等待、PP01–PP10/MAX）。
- 仅修改 Markdown，未修改应用或模拟源码。没有新增实窗、新手试读或真实性能证据。

## 2026-12-26 更新验证（Phase 33–35）

- 程序基线 26f4ad0；Node v24.16.0、npm 11.13.0。实际执行 npm run check，类型检查、Biome及545/545单元/领域测试通过；实际执行 example:phase33、example:phase34、example:phase35 均退出0。这是作者复核合成实验，不是新增Windows人工试读或真实硬件测试。
- 源码及参考工程链接：[TP09](../examples/phase33-reference/TP09.llmlab)、[HP11](../examples/phase34-reference/HP11.llmlab)、[EP11](../examples/phase35-reference/EP11.llmlab)；验收报告 [33](../docs/PHASE_33_TEST_REPORT.md)、[34](../docs/PHASE_34_TEST_REPORT.md)、[35](../docs/PHASE_35_TEST_REPORT.md)。
- Phase 35 主线 [CI 51921353556](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51921353556) 三项已终态成功，两个 Windows 工件对应 26f4ad0。人工 125%/微软拼音是已有 [Phase35 证据](../docs/evidence/phase35/p35-real-scale.json) 与 [IME证据](../docs/evidence/phase35/p35-ime-41072.json)，原受测 SHA 724ee7e；新教材未声称重新进行人工验收。
- 本次增加三章与一章综合练习、四份分章答案、三张 SVG 示意图。保留旧章节历史口径；没有新增应用中的教师/学生管理、评分、真实推理或宿主执行功能。教学时长为设计值，没有新手试读数据。
- 本次交叉核对：29章与29份分章答案全部入索引，476处本地相对链接均存在，列出的有效脚本名与 package.json 一致，三张 SVG 均通过 XML 解析。11+44+45=100组生成工程已通过；另从仓库已有的37份参考工程读取并独立复算40条冻结记录，一致；对 TP03/TP05/TP08、HP02/HP03/HP04、EP03/04/06/09/12 的13组代表数值断言通过（含故障边界）。不将这些自动检查表述为新的实窗或真实硬件性能。
