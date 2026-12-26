# 附录 · 工程文件与证据格式速查

[回课程首页](README.md) · [命令与样例索引](appendix-cli.md) · [来源与验收](sources.md)

核对基线：main `26f4ad0`（Phase 35 已合入，2026-12-26）。本页只汇总读文件、排错和交接时会用到的版本、字段和限制；字段与限额以 `docs/architecture` 与源码为准，不代替正式 schema。

## 工程外层版本（.llmlab）

|外层版本|引入阶段|什么时候写出|要点|
|---|---|---|---|
|v1|Phase 1|最早的单场景工程：可编辑、停止的 A，保留原部署、拓扑、虚拟文件与布局|历史 FP16 K/V，无轨迹；仍可导入，保存时按当时规则重选版本|
|v2|Phase 2|保存 A 布局、全部停止态工作区设置、可选独立 B、选中场景、虚拟故障计划与固定规则|不保存运行状态、事件或分配；可带轨迹 v1|
|v3|Phase 3|实际引入新资源规则、教学清单或 trace v2 时才写|每场景可选 `phase3-resource-v1`；内嵌仍是停止态 v1 工作区|
|v4|Phase 16|使用 vLLM/SGLang 部署，或轨迹 v3（包括只在 B）|固定四个可执行引用和两个 Phase 16 资源规则 ID|
|v5|Phase 17|引入扩展架构语义和规则（MoE/MLA 等）|项目 5 / 轨迹 4|
|v6|Phase 18|正式正 S，或被保存场景／轨迹带正 S（共享前缀）|项目 6 / 轨迹 5；批量计划 v4|
|v7|Phase 26|有 1–8 条调度实验记录|`scheduling.version = 1`，`baseSchemaVersion` 声明基础 v2–v6|
|v8|Phase 27|有显式分片绑定、多 GPU，或实际保存了 v6 轨迹|同级可选 Phase 26 记录，不带 v7 的 `baseSchemaVersion`；其中调度记录仍为 v1（仅单卡）|
|v9|Phase 28|有至少一条多卡调度记录|`scheduling.version = 2`（有序条目 kind 为 single 或 sharded），`baseSchemaVersion` 可为 v2–v6 或 v8|
|v10|Phase 30|有至少一条路由记录|先按旧规则得到完整 v2–v9 外层，记为 `priorSchemaVersion`，再加 `routing.version = 1`；`baseSchemaVersion` 原样保留|
|v11|Phase 31|显式保存集群配置或完整集群历史|`preClusterSchemaVersion` 为旧外层 2–10；配置 A/B 各一份，历史最多 2 条；旧 `priorSchemaVersion`/`baseSchemaVersion` 不变|
|v12|Phase 32|有流水线（PP）配置或历史|`prePipelineSchemaVersion` 为旧外层 2–11；`pipeline.version = 1`，`setups` 每场景 1 份、`records` 全工程 2 份|
|v13|Phase 33|有 TP 配置或历史|`preTensorSchemaVersion` 为旧外层 2–12；`tensor.version=1`，每场景一份配置、全工程两条历史|
|v14|Phase 34|有 TP+PP 混合配置或历史|`preHybridSchemaVersion` 为旧外层 2–13；`hybrid.version=1`，每场景一份配置、全工程两条历史|
|v15|Phase 35|有 EP 配置或历史|`preExpertSchemaVersion` 为旧外层 2–14；`expert.version=1`，每场景一份配置、全工程两条历史|

## 版本字段与回退规则

- `baseSchemaVersion`（v7、v9）：声明「忽略调度记录后」的基础版本。v7 为 2–6；v9 为 2–6 或 8。v8 不用这个字段：它的 Phase 26 记录同级可选，版本仍是 v1。
- `priorSchemaVersion`（v10）：v10 之前按旧规则写出的完整外层版本（2–9）。读取时先按它还原并验证旧结构，再验证 `routing.version = 1` 的路由记录。
- `preClusterSchemaVersion`（v11）：去掉集群配置／历史后，原来的外层版本（2–10）。旧 `priorSchemaVersion`、`baseSchemaVersion` 保持不变。
- `prePipelineSchemaVersion`（v12）：去掉 PP 数据后，原来的外层版本（2–11）。
- `preTensorSchemaVersion` / `preHybridSchemaVersion` / `preExpertSchemaVersion`（v13–v15）：分别声明去除 TP / 混合 / EP 数据后需要还原校验的旧完整外层（2–12、2–13、2–14），保留更内层的版本链。
- **选版规则：有新数据才升版本。** 没有相应数据时按旧规则写出，不写空的升级字段；删除最后一条相应数据后再另存，会按剩下的旧数据重新选版本（例如删光调度记录回到基础 v2–v6，删光集群数据回到 v10）。已经另存的原件不会被改写。
- 打开只做结构、版本、范围与引用校验；**主动「按原条件复算」**才比较设备、字段和整数。复核状态不写进文件，重开回到「未复核」。

以 v11 为例（概念示意，只有存在集群数据时才有这一层）：

```text
外层 v11
├─ preClusterSchemaVersion: 10   ← 去掉 cluster 后按它还原的旧外层版本
├─ cluster: { setups, records }  ← 这次新增的集群配置与历史
└─ 其余旧外层字段（含 v10 的 priorSchemaVersion、routing 等）
```

## 随工程保存的证据子格式

|格式|版本与首次阶段|保存什么|限制与备注|
|---|---|---|---|
|部署轨迹（工程内的 trace）|v1 Phase 2；v2 Phase 3（显式资源规则）；v3 Phase 16（框架规则）；v4 Phase 17（架构）；v5 Phase 18（共享前缀）；v6 Phase 27（显式分片／多 GPU）|固定规则、停止的拓扑与正式配置、动作、检查点、事件与账本|默认不保存，需选「保存时附带轨迹」。每条最多 64 个动作、64 个预期事件、8 个故障、96 个预检预留。重开不恢复活动分配；点「隔离重放轨迹」才复算|
|调度实验记录|v1 = Phase 26（外层 v7；v8 上只允许单卡）；v2 = Phase 28（外层 v9，多卡）|冻结来源、输入（视角、按序请求、S、T）、可选观察点、预期摘要／逐行／峰值等|1–8 条。只校验结构，复算才比较数字；没有「已复核」标记；v2 多卡固定 `layer-shard-v1` 与 `sharded-admission-v1`|
|路由记录|v1 = Phase 30（外层 v10）|来源事实、请求、离线脚本，三策略的终态、尝试、等待区间、决策、逐卡首峰和守恒量|1–4 条，与调度记录限额分别计算；三策略互相隔离，读档不自动复算|
|集群配置与历史|v11（Phase 31）|A/B 各一份配置；最多 2 条完整比较历史：规范化源事实、请求／尝试／等待／决策、逐节点与卡账单、方向流量、中断与守恒|打开只校验结构；主动独立计算并逐字段比对；载入只替换请求与离线，保留当前拓扑、资源和方向|
|流水线配置与历史|v12（Phase 32），`pipeline.version = 1`|每场景 1 份 setup；全工程最多 2 条 history：原始模型与资源事实、两列紧凑统计、关键观察点|打开未复核；E = 0 时不适用气泡；两列全部成功且输出一致才展示加速比|
|TP 配置与历史|v13（Phase 33），`tensor.version=1`|逐卡、逐层矩阵片、环轮次及观察点、冻结输入|各场景一份配置、全工程2记录；物理边界非法在打开时拒绝|
|混合配置与历史|v14（Phase 34），`hybrid.version=1`|阶段/Rank、逐卡预算、段内环与前向反馈、方向汇总及观察点|各场景一份配置、全工程2记录；历史冻结，主动独立复算|
|EP 配置与历史|v15（Phase 35），`expert.version=1`|放置与选择、归属卡、四列冻结证据、分发回送方向和观察点|各场景一份配置、全工程2记录；载入只替换脚本，不把历史硬件带到当前|
|批量计划（.llmplan）|v1 Phase 4；v2 Phase 16；v3 Phase 17；v4 Phase 18；v5 Phase 29|独立 UTF-8 JSON：来源、外层/基础版本、规则、固定输入、轴或候选集合、预算|v1–v4 为单轴（context、parallel、gpuLayers）；v5 为 C、P、有序层向量三组显式集合，最多 64 个组合。v1 限制 16 KiB、深度 8；导入不自动运行|
|批量报告（kind=llmlab-sweep-report）|v1–v4 为单轴报告；v5 Phase 29 为多卡报告|只读 JSON（可同时导出 Markdown）：逐点终态、分项账单、逐卡预算与余量、规范坐标、排名、上下文边界等|报告版本与计划版本同代（v5 计划对应 v5 报告）；单份 ≤ 1 MiB UTF-8；未知不补 0；报告不能导回计划或工程|
|报告比较摘要（kind=llmlab-report-comparison）|v1 旧单轴；v2 Phase 17 扩展；v3 Phase 29|两份完整报告的只读对照；v3 按 (C, P, 有序层向量) 并集对齐，差值一律右减左|缺项、未运行、未知和零各自保留；不能覆盖输入报告，也不能恢复私有工程|

## 硬性限制（按架构文档与源码核对）

|项目|限制|
|---|---|
|整个工程／实验文件|不超过 1,048,576 个 UTF-8 字节（1 MiB）；恰好 1,048,576 B 可以，多 1 B 拒绝。严格 JSON，拒绝重复键；实验文件 JSON 深度不超过 20。超限拒绝，不截断、不部分写入|
|调度实验记录|最多 8 条（单卡与多卡合计）|
|路由记录|最多 4 条|
|集群配置与历史|配置 A/B 各 1 份（共 0–2 份），历史最多 2 条|
|流水线配置与历史|setup 每场景 1 份，records 全工程最多 2 条|
|TP、混合、EP 配置与历史|三种归档各自计限额：每场景1份（A/B合计最多2），全工程各最多2条历史；整个工程仍1MiB|
|调度实验记录的名称（v1/v2）|去首尾空白后 1–64 个 Unicode 码点；拒绝空名、控制字符和同工程重名|
|调度实验记录中的请求（v1/v2）|每条 1–32 行；请求 ID 符合 `^[A-Z][A-Z0-9]{0,7}$`；到达步 0–4096；计划输出 1–512；T 为 1–32768（仅预填充／复用视角）|
|链路|带宽 b 为 1–1,048,576 B/逻辑步；固定延迟 0–64 步；每个有序对最多一条，禁止自环和重复方向|
|路由与集群的规模|路由 1–4 个实例、1–4 张卡、1–32 条请求；集群 1–4 个节点；流水线（Phase 32）的每个阶段选 1–4 张本地卡|

> 上面两条带「调度实验记录」前缀的约束只适用于调度实验记录（v1/v2）；路由、集群、流水线记录的名称/请求标识有自己的规则（例如后三者的请求 ID 允许 `^[A-Za-z0-9_-]{1,32}$`、名称只要求非空且至多 64 个 UTF-16 码元），详见各阶段 docs 与源码。

## 读文件时先分清

|情况|怎么理解|
|---|---|
|字段是 `null`、0，或没运行|`null` 表示未知／不可用／未运行／未到达；`0` 表示已知为零（包括实际未分配）。未知不补 0，未检查的池不伪造预算、需求或空闲值|
|文件里存了预期值|只是文件写的预期；「未复核」是打开后的正常初始状态。主动复算发现不一致时保留原件，按稳定字段路径报告首个差异|
|复算与「载入到当前场景」|「按原条件复算」用记录自己的 `source` 在隔离环境重算，不改当前部署；「载入到当前场景」确认后按该工具只替换其允许的输入：TP/混合可载入请求和离线脚本，EP还包括归属与专家模板/覆盖；当前设备、压力和方向不被历史替换，还要手动比较|
|删掉最后一条数据再另存|按当时剩下的旧数据重新选版本；之前已另存的文件不变|
|旧客户端打不开|v7 起旧客户端无法读取；换用支持该版本的客户端打开或升级。要留给旧客户端，升级前先另存旧版文件；不要用新版文件覆盖原件|
|重开后想接着运行|打开只恢复停止态输入与可选证据，不恢复运行中的部署、活动分配、已发布缓存或窗口状态；需要手动 Run|

来源：[PROJECT_MIGRATION_AND_REPLAY](../docs/architecture/PROJECT_MIGRATION_AND_REPLAY.md) · [MULTI_GPU_SHARDING](../docs/architecture/MULTI_GPU_SHARDING.md) · [INSTANCE_ROUTING](../docs/architecture/INSTANCE_ROUTING.md) · [CLUSTER_SCHEDULING](../docs/architecture/CLUSTER_SCHEDULING.md) · [PIPELINE_PARALLELISM](../docs/architecture/PIPELINE_PARALLELISM.md) · [TENSOR_PARALLELISM](../docs/architecture/TENSOR_PARALLELISM.md) · [HYBRID_PARALLELISM](../docs/architecture/HYBRID_PARALLELISM.md) · [EXPERT_PARALLELISM](../docs/architecture/EXPERT_PARALLELISM.md) · [OFFLINE_EXPERIMENT_PLANS](../docs/architecture/OFFLINE_EXPERIMENT_PLANS.md) · [EXPERIMENT_REPORTS](../docs/architecture/EXPERIMENT_REPORTS.md) · [REPORT_COMPARISON](../docs/architecture/REPORT_COMPARISON.md)；各 `PHASE_*` 手册见[来源与验收](sources.md)。
