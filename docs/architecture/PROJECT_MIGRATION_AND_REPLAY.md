# Project migration and A/B isolation

## Phase 28 · 工程版本选择

|忽略调度记录后的基础|调度记录|工程 / 调度存档|
|---|---|---|
|普通 v2–v6|无|基础版本|
|普通 v2–v6|仅单卡|v7 / v1|
|有分片或轨迹 v6，基础为 v8|无或仅单卡|v8 / 可选 v1|
|普通 v2–v6 或 v8|至少一条多卡|v9 / v2|

v9 扁平保留 schemaVersion、baseSchemaVersion、rules、active、a、可选 b 和 scheduling。基础不允许 7。基础 8 保留 rules8 的分片证据校验和旧计划限制。普通基础沿用原来的计划语义，即使当前设备已移除也能复算历史记录。删除最后一条多卡实验后重新按表选择版本。

v2 有序列表用 kind 为 single 或 sharded 的条目包装 record。单卡仍按原 v1 校验。多卡固定 layer-shard-v1 和 sharded-admission-v1，记录原始分片事实、两侧汇总、逐卡首次峰值、显存等待时长、首个试算、拒绝和可选设备观察点。打开时只校验结构、范围与引用，复算才比较设备、字段和整数。互相抵消的差异仍会被发现。复核不认证文件来源，不持久化复核状态。

两类记录共用 8 条、1 MiB UTF-8、重复键和深度保护。保存前验证实际输出，旧客户端无法打开 v9，请另存保留原件。轨迹和调度实验独立。载入当前场景仅在确认后替换队列、模式、实验 S 和适用的 T。

## Historical project formats

A `.llmlab` file is input, not a running process. The Windows desktop opens project schema v1–v4 using the existing local file dialog and strict 1 MiB UTF-8 cap. The JSON scanner rejects duplicate members and excessive nesting. Documents open into a staged, isolated workspace. If any field, rule reference, fault, layout entry, or virtual resource is invalid, the current project is not replaced.

| Schema | Behavior |
| --- | --- |
| 1 | Phase 1 input. Opens as an editable, stopped A with the original deployment, topology, virtual files, and layout. The preserved example is not rewritten. |
| 2 | Saves the A layout and all stopped workspace settings, optional independent B, selected scenario, virtual fault plans and pinned rules. Supports stable re-encoding if inputs are unchanged. No runtime state, events, or allocations are restored. |

Create B from stopped A. A's input dispatcher then rejects configuration and topology mutations; explicit run, pause, resume, step, and stop still work. B is constructed with independent copies of the inputs, positions, and fault plan. Switching is blocked while the active scene is running or paused. To recreate B from A, stop both scenes and confirm replacement in the desktop. Comparison reads events and results from each scene; missing or unobserved values are Unknown.

For the first exercise, open the v1 fixture, set context to 4096, then freeze A and create B. Run A at 8 GiB. Switch to B, set only context to 8192 and run. In the comparison panel preview raising B's virtual GPU to 12 GiB, confirm, and run again. A stays at 4096 and 8 GiB. Stop B to release its allocations. Save as a new file, then reopen and confirm both are stopped.

## Optional trace and explicit replay

In a scene, run or step the simulation, optionally pause and resume, and stop it. Check “保存时附带轨迹” before choosing “保存 / 另存为” to include that scene's latest recorded run (and any recorded run for the other scene). Leave it unchecked to export inputs only. Ordinary open restores stopped inputs and does not apply any historical allocations or events. The timeline button “隔离重放轨迹” explicitly verifies the latest trace of the selected scene without writing to either A or B.

Trace version 1 records the pinned simulator/config/fault/engine rules, stopped virtual topology and effective settings, model metadata, pre-run reservations, fault plan, logical actions and checkpoints, and the observed event sequence and ledger. No random process or seed is used. Replaying recomputes each action through Workspace and the Lab scheduler. It reports the first divergent checkpoint or event field, followed by ledger and terminal outcome checks. Wall-clock presentation, transport IDs and origins of replayed actions, and allocation presentation source are excluded. Event source, sequence and diagnostic details are compared. Stop/Reset retains historical evidence immediately before clearing events and releasing runtime allocations; the post-stop idle state and zero logical event count are checked separately. The trace does not duplicate the virtual file bodies or layout; those remain scene inputs in the project.

A project including traces remains within 1 MiB, with the same depth and duplicate-key protection. Each trace has at most 64 actions, 64 expected events, eight faults and 96 pre-run reservations. Excess is reported rather than silently cropped. Unknown versions or malformed structure fail during staged open. Altered legacy evidence remains inert and reports the first mismatch on explicit verification. Phase 16 trace v3 also recomputes during staged open; mismatch rejects the enclosing input without replacing the active project.

The Windows E11 smoke substitutes only file dialog selections, while exercising real IPC, files, validation and rendering. It steps, pauses, resumes, saves with a trace, reopens stopped, verifies successfully, and changes event 2’s diagnostic rule in a separate fixture to assert exact first-difference reporting.

## Phase 3 compatibility

| Envelope | Resource behavior | Trace |
| --- | --- | --- |
| Project schema v1 | Historical FP16 K/V; no editable resource profile | No trace |
| Experiment schema v2 | Historical `phase2-resource-v1` | Only `offline-trace/1`, unchanged |
| Experiment schema v3 | Per-scene optional `phase3-resource-v1` profile; an omitted profile preserves Phase 2 | Historical trace v1 remains replayable; trace v2 has its own explicit resource profile |

The nested stopped workspace is still a bounded v1 input and rejects new fields. The v3 envelope carries the exact resource profile separately. A trace v2 independently embeds the profile that generated it, rather than borrowing the current A/B settings. Import never restores allocations or launches the queue. Trace replay seeds the independent workspace, explicitly runs bounded recorded actions, and identifies the first difference. A Phase 3 profile can be used only with supported geometry and is not a real backend capability statement.

## Phase 3 兼容矩阵

| 项目 | 轨迹 | 读取后 |
|---|---|---|
| schema v1 | 无 | 单场景，历史规则，停止 |
| schema v2 | 无 / trace v1 | 旧规则，保留 A/B 冻结、配置及故障；显式重放 |
| schema v3 | 无 / trace v1 或 v2 | 每场景选用旧/新规则；教学输入可保存，证据复算 |
| 未知或不匹配的格式 | 任意 | 验证拒绝后保持当前场景 |

只有实际引入新规则、教学清单或 trace v2 才写 schema v3。每个 v3 场景保留严格的停止型内嵌 v1，不把 Phase 3 字段混入旧解析器。旧轨迹仍使用 v1 的事件/诊断形状。v2 轨迹固定运行选用的规则和 K/V 来源，独立复算后逐路径报告首个差异。保存不恢复活动账本、在途事件或进程。

## Phase 4: independent files and trace write protection

Project v1 and experiment v2/v3 are unchanged. The opened outer schema is remembered outside persisted project data for plan binding. Plan v1 and report v1 are separate formats. A new or re-saved project displays the version used for subsequent plan binding. Exports containing traces are read by the same project decoder before saving. An unsupported trace produces an explicit error and leaves existing files untouched; saving without the trace remains an explicit choice. IDs originating from non-colliding historical allocations remain stable.

## Phase 13 · 部署诊断

该阶段不新增文件字段。会话摘要保存在 Workspace 私有字段，snapshot、lastRun 与输入序列化契约不变。保存后仍可查看现场摘要，重新打开只恢复项目输入和可选轨迹。复制 B、实验候选、轨迹验证各自持有独立工作区。A/B 切换保留原场景实例，冻结规则继续由 dispatch 强制执行。


## Phase 16

Project v4 reuses the stopped v1-shaped workspace payload. It is required by a vLLM or SGLang deployment or a v3 trace, including only B. Legacy v1–v3 projects and v1–v2 traces cannot carry the new deployment or command. New rule metadata fixes all four executable references and both Phase 16 resource rule IDs. A trace v3 stores a nullable explicit K/V resource profile; null means historical implicit FP16 and does not change the engine-specific formula. Project drafts/reference samples and runtime allocations do not persist.

## Phase 17 扩展

项目 5 / 轨迹 4 固定扩展语义和架构规则。A/B、未部署已登记模型、故障和保存的轨迹共同决定项目版本。重放由输入复算，不接管当前工作区。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：项目 6、轨迹 5

项目 1–5、轨迹 1–4 保留原读写与严格字段。正式正 S、被保存的场景或正 S 轨迹需要项目 6；使用共享的轨迹采用版本 5，固定共享规则与框架、模型引用。只在全部保存内容无需共享语义时降回原格式。打开时无运行分配，隔离重放按输入重算。

## Phase 26 · 工程 v7 外层

|记录|工程外层|场景基础格式|批量计划与轨迹|
|---|---|---|---|
|无|原有写出规则 v2–v6|与外层一致|不变|
|1–8 条|v7，`scheduling.version = 1`|由 `baseSchemaVersion` 声明 v2–v6|计划按基础版本选择；v6 对应计划 v4。轨迹沿用基础场景格式，可明确省略|

v1 旧工程仍可导入；保存时按原有规则选取新版。v7 严格按字段读取，内嵌记录引用 A 或已存在的 B，名字最多 64 个 Unicode 码点，文件整体上限 1,048,576 UTF-8 字节、JSON 深度上限 20。移除全部记录后另存会回到基础写出规则，不改写已另存的原件。打开发现结构问题时原工作区保留。v7 不向旧客户端兼容，保留旧文件请使用另存为。

Phase 27 已合入（PR #32）。[有序虚拟 GPU 分片](MULTI_GPU_SHARDING.md)复用既有模型成本，按稳定设备 ID 独立核对；多卡不是实际框架支持或硬件性能承诺。

## 工程 v10 · 独立路由记录

只有至少一条路由记录时写入 v10；先生成原有 v2–v9 工程，保留为 priorSchemaVersion 并加 routing.version=1。baseSchemaVersion 仅沿用原文件的真实基础。原分片、轨迹与调度记录保持；删除最后一条路由记录后按原写入规则重新选版本。读取先严格还原旧结构再验证路由记录；历史复算独立于当前工作区，不自动执行。整个文件仍限制 1 MiB UTF-8。详见 [INSTANCE_ROUTING](INSTANCE_ROUTING.md)。


## v11 · 集群配置与记录

显式保存配置或完整集群历史时，外层11包住旧2–10，preClusterSchemaVersion声明实际旧外层；旧 priorSchemaVersion/baseSchemaVersion不变。配置A/B各一份、历史最多2条，旧调度8条和路由4条分别限制。严格 JSON、深度20和整体 1 MiB 保持。删除最后新数据重新计算旧版本，打开只校验结构不自动验证；独立复算、载入当前请求及故障不覆盖现有资源。见 [CLUSTER_SCHEDULING](CLUSTER_SCHEDULING.md)。

工程 v12 新增 pipeline(version=1,setups,records)，prePipelineSchemaVersion 保存去除 PP 后 2–11 外层；严格验证原有工程与 PP，保存 1 MiB/深度20 限制不变。删除最后一个 PP 数据按当前旧数据重新选择外层。

## v13 · TP 配置与历史

显式保留 TP 配置或比较后写入 v13。`preTensorSchemaVersion` 记录移除 TP 后的旧外层 2–12，`tensor.version=1` 保存 `setups` 和 `records`。A/B 每场景最多一份 TP 配置，全工程最多两条 TP 历史，整体仍限 1 MiB UTF-8 与 JSON 深度 20。打开先校验旧工程，再检查 TP 的字段、引用、实际候选时钟与块长。范围内的证据差异由用户主动「独立复算」时定位。删除全部 TP 数据后按当前工程的旧写出规则重新选版。详见 [张量并行架构](TENSOR_PARALLELISM.md)。

## v14 · 混合并行配置与历史

显式保留混合配置或收录完整比较后，工程采用平铺 v14 外层。`preHybridSchemaVersion` 记录去掉混合数据后旧外层的 2–13 版本，`hybrid={version:1,setups,records}` 保存 A/B 各最多一份配置及全工程最多两条历史。读取时恢复内层版本交既有读取器校验，再核对混合输入、引用、列和物理范围。删除最后一项混合数据后按当前工程内容重新选版。工程仍限 UTF-8 1 MiB 和 JSON 深度 20。

重开后的历史未复核，用户主动从冻结输入生成对照，逐字段显示合法证据差异。根据当前条件载入时先预览，确认后只替换队列与计算离线脚本。旧 TP、PP、集群、路由、调度历史独立读取与复算，批量 v5 和摘要 v3 按旧内层资格判断。[混合并行架构](HYBRID_PARALLELISM.md)

## v15 · 专家并行配置与历史

主动保留专家配置或收录比较时，平铺新增 `preExpertSchemaVersion`（2–14）及 `expert={version:1,setups,records}`。A/B 各最多一份配置，全工程两条完整历史。恢复旧版本交既有读取器后，再验证专家结构、引用、范围和时钟。删除最后一项专家数据时按其余内容重新选版，文件上限仍为 UTF‑8 1 MiB 和 JSON 深度 20。

重开后历史未复核。独立复算使用冻结输入并逐字段比较证据，预览后载入脚本则只替换请求、归属、模板、覆盖和离线脚本，保留当前设备与网络。批量 v5 和摘要 v3 依旧按旧内层资格判断。[专家并行架构](EXPERT_PARALLELISM.md)

## Phase 36 · v16 负载均衡

新增独立 `balance` 归档版本1，外层保存 `preBalanceSchemaVersion` 为2–15；最后新配置与历史删除后按其余数据降版。读取以严格 JSON 容量、深度、物理事实与候选前缀为门槛，打开即空闲未复核；独立复算不能使用保存胜者。旧 v1–v15 与报告格式不变。详见 [专家负载均衡](EXPERT_LOAD_BALANCING.md)。

## Phase 37 · v17 动态重平衡

显式保留配置或收录比较后写 `rebalance` 归档版本 1，外层 `preRebalanceSchemaVersion` 为 2–16。读取时先恢复前置版本并交给已有读取器，再核对新增配置、记录和物理一致性。场景 A、B 各有一份配置限额，全工程至多两条新记录。重开后工作台空闲，历史未复核。独立复算从记录冻结的输入和初始表重跑；经确认载入流量则在当前设置上应用新的模板和批次顺序。删除最后一项新数据后按剩余内容降版。[动态重平衡架构](EXPERT_REBALANCING.md)

## Phase 38 · v18 权重迁移（已交付）

显式保留配置或收录比较时，按旧规则确定前置版本 `2–17`，在同一层写入 `preMigrationSchemaVersion` 和 `migration={version:1,setups,records}`。场景 A/B 各最多一份配置，全工程至多两条比较，仍受 UTF-8 1 MiB 和 JSON 深度 20 限制。读取时用前置版本还原旧工程并核对新增归档，删除最后一项迁移数据时重算所需版本。批量资格沿用还原后的旧工程。

打开只校验结构与可核对的不变量，显示未复核。主动复算从记录的冻结输入、初始表和空窗口重跑四列，差异定位到列、批、阶段及适用的方向、份和包。按份归档整包段与短尾，用规范十进制字符串保存长整数并按需定位包。仅载入流量前先预览并核对物理映射与当前中断脚本边界，确认后才应用模板和批次顺序。[权重迁移架构](EXPERT_MIGRATION.md)

## Phase 39 · v19 TP+EP 配置与历史（开发中）

仅显式保留配置或收录比较使用 v19。前置版本字段为 `preTensorExpertSchemaVersion`（2–18），历史位于 `tensorExpert`，删除最后一项 TP+EP 数据后按剩余内容重新选版。打开后历史标为「未复核」，主动复算使用冻结来源。「仅载入流量」则先预览，再按当前配置执行。[文件协议与复算](TENSOR_EXPERT_PARALLELISM.md#文件协议与复算)

## Phase 41 · v21 切点搜索记录

仅显式「收录完整搜索」写 v21：顶层 `preCutSearchSchemaVersion`（2–20）为去掉搜索字段后的实际前置版本，`cutSearch={version:1,records}` 全工程 1–2 条。读取时先验版本与封套，剥离 v21 字段交旧读取器，再校验记录；不自动全搜索。删除最后一条搜索后按剩余内容重算版本，TR11 v20 与 TE11 v19 原字节可恢复。独立复算只取冻结来源，按切点、列序、字段序报告首差。见[流水线自动切点搜索](PIPELINE_CUT_SEARCH.md)。

## Phase 42 · v22 联合搜索记录

显式收录完整联合搜索后写 `schemaVersion=22`、`preCutWindowSchemaVersion`（2–21）及 `cutWindow={version:1,records}`。前置版本为去掉联合字段后实际写出的版本，联合记录限 1–2 条，各旧档案限额独立。按有效窗口、切点及固定列序保存摘要，同时保留冻结来源的原始窗口和收录时偏好。浏览和应用仅操作结果或草稿，按当前所保留的数据确定写出版本。

领域和 Electron 入口按同一严格 UTF-8 JSON 规则读取，沿用 1 MiB 上限和深度 20。读取时用实际前置版本还原旧工程，再校验联合记录的规范坐标、偏好、场景和可直接判定的准入及通信账。保存前编码并回读，超限时保留原文件和现有历史。重开后的记录未复核；主动复算按冻结来源重新生成全表，依窗口、切点、列和字段报告首差。批量 v5 与摘要 v3 资格由还原的旧工程决定。

在 CS01 v21 副本中收录两条 JW12 后，删完联合条目可恢复 CS01 原字节，再依次删除固定窗口搜索和三维资料，核对 TR11 v20 与 TE11 v19。反向可先删除固定窗口搜索及三维资料，外层保持 v22，前置依次为 20 与 19；复算联合历史后，删完联合记录可恢复 TE11 原字节。[联合搜索架构](PIPELINE_CUT_WINDOW_SEARCH.md) · [实验手册](../PHASE_42_EXPERIMENTS.md)
