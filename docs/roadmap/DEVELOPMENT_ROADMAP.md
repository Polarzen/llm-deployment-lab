# 开发路线

|阶段|交付边界|离开条件|
|---|---|---|
|0 基础验证|离线 CLI、合成目录、确定性容量与事件|[POC 和测试证据](../PHASE_0_TEST_REPORT.md) 可复现，PR 由所有者审查|
|1 单机实验工作区|Windows 桌面、类型化画布、共享 Shell、事件检查和项目恢复|按[完整 GOAL](PHASE_1_GOAL.md) 验证离线工作流与隔离|
|2 离线对照实验|资源证据、引擎版本矩阵、受限虚拟配置、五类故障、A/B 与确定性重放|按 [Phase 2 实验](../PHASE_2_EXPERIMENTS.md) 验收 E01–E12，Windows/Ubuntu CI 通过并提交独立 PR|
|3 资源规则|分块编码、KV 布局和容量边界|[交付报告](../PHASE_3_FINAL_REPORT.md)|
|4 批量实验|离线单变量计划、批量执行、只读报告|[交付报告](../PHASE_4_FINAL_REPORT.md)|
|5 报告复核|按共同取值对齐、差异分析、脱敏摘要|[操作与验收](../PHASE_5_EXPERIMENTS.md)|
|6 报告校验增强|保留固定模型几何校验、诊断一致性、单侧证据和输入写保护|[报告复核契约](../architecture/REPORT_COMPARISON.md)|
|7 采样实验室|合成 Token 分布、采样对照与轨迹复现|[操作与验收](../PHASE_7_EXPERIMENTS.md) · [交付报告](../PHASE_7_FINAL_REPORT.md)|
|8 微调资源|LoRA / QLoRA 双方案、分项字节、阶段峰值与相邻微批边界|[详细 GOAL](PHASE_8_GOAL.zh-CN.md) · [架构与假设](../architecture/ADAPTER_MEMORY.md) · [交付报告](../PHASE_8_FINAL_REPORT.md) · PR #10 已合入|
|9 训练配置序列|单卡固定方案下的有序节点、首次越界、未知证据与相邻字节差异|[详细 GOAL](PHASE_9_GOAL.zh-CN.md) · [原始候选](PHASE_9_GOAL.md) · [操作](../../README.md#phase-9--训练配置序列--simulation) · [架构](../architecture/ADAPTER_MEMORY.md)|
|10 配置切换显存|两种有限的内存分配顺序、切换与完整路径的峰值、条件上下界和分项证据|[详细 GOAL](PHASE_10_GOAL.zh-CN.md) · [验收](../PHASE_10_EXPERIMENTS.md) · [架构](../architecture/ADAPTER_MEMORY.md#phase-10-切换显存)|
|11 暂存敏感性|完整和相邻路径的整数临界值、峰值换位、未知区间和只读预览|[详细 GOAL](PHASE_11_GOAL.zh-CN.md) · [验收](../PHASE_11_EXPERIMENTS.md) · [架构](../architecture/ADAPTER_MEMORY.md#phase-11-暂存敏感性)|
|12 虚拟 GPU 容量诊断|最小总容量与缺口、限制位置、未知下界、域上限以及只读 ±1 B 回代|[详细 GOAL](PHASE_12_GOAL.zh-CN.md) · [验收](../PHASE_12_EXPERIMENTS.md) · [交付](../PHASE_12_FINAL_REPORT.md)|
|13 部署拓扑与故障诊断|启动检查、设备与事件定位、运行账单、会话内两次对照|[详细 GOAL](PHASE_13_GOAL.zh-CN.md) · [验收](../PHASE_13_EXPERIMENTS.md) · [交付](../PHASE_13_FINAL_REPORT.md)|
|14 工作台易用性|完整身份与短标签、参数规模、深色微调、按运行返回和按池对照|[详细 GOAL](PHASE_14_GOAL.zh-CN.md) · [验收](../PHASE_14_EXPERIMENTS.md) · [交付](../PHASE_14_FINAL_REPORT.md)|

|15 布局预检与工作台回归|保留双方案原始输入、单侧修正、焦点和历史证据|[GOAL](PHASE_15_GOAL.zh-CN.md) · [验收](../PHASE_15_EXPERIMENTS.md) · [交付](../PHASE_15_FINAL_REPORT.md)|
|16 推理框架模拟|vLLM 逐序列块预留、SGLang Token 槽预算；DeepInfer 和 TensorRT-LLM 仅预检|[GOAL](PHASE_16_GOAL.zh-CN.md) · [验收](../PHASE_16_EXPERIMENTS.md) · [交付](../PHASE_16_FINAL_REPORT.md)|

|17 MoE 与 MLA 部署预算|总参与活跃参数独立、压缩缓存分项、框架槽位及容量反查|[GOAL](PHASE_17_GOAL.zh-CN.md) · [架构](../architecture/MODEL_ARCHITECTURES.md) · [验收](../PHASE_17_EXPERIMENTS.md)|

## 状态与基线

Phase 7 已经通过 PR #8 合入（`a5be4d3`）。`cff6f7b` 是独立的课堂模块移除前置提交，不计作 Phase 8 新功能。Phase 8 的[原独立提案](PHASE_8_GOAL.md)保留供参考，实施以详细 GOAL 为准。Phase 9 在独立分支实施，保留原始候选供参考；验收及合入状态以交付报告和 PR 为准。Phase 9 已由 PR #12 合入，main f3c2dc6。Phase 10 已由 PR #13 合入，main 78536b9。Phase 11 已由 PR #14 合入，main 7ffdbb8。Phase 12 已由 PR #15 合入 main 6aa48e9。Phase 13 已由 [PR #16](https://github.com/Polarzen/llm-deployment-lab/pull/16) 合入 main 299d57d。Phase 14 保留模型 ID、项目格式和两条会话历史。参考模型用标称规模，其余按参数计数。主界面与微调共用深色样式。同名设备可查完整 ID，故障定位可逐段返回。纯 CPU 不判 GPU 恰满，换线按池判断可比性。

各阶段保持离线，不加载模型权重，不执行真实训练、推理或宿主命令。无教师/学生角色、课堂管理、习题、评分或提交入口。

### Phase 18 · 共享前缀与容量反查

在原部署工作台增加前缀槽位、显存预算、最小公共前缀和固定前缀最大上下文反查；兼容旧项目与报告。各阶段独立审查，见 [Phase 18 GOAL](PHASE_18_GOAL.zh-CN.md) 及 [证据索引](../PHASE_18_EXPERIMENTS.md)。


## Phase 19 · 连续批处理与推理请求调度模拟

在现有工作台内按到达、释放、FIFO 准入与整数显存账单比较固定批次和连续批处理。见[任务书](PHASE_19_GOAL.zh-CN.md)和[验收实验](../PHASE_19_EXPERIMENTS.md)。

## Phase 20 · 分块预填充、每步预算与首个输出

沿用现有请求面板，新增整段与分块预填充对照。区分每步预算和驻留显存、首个输出与完成，以及预算、并发、显存和排队限制。见[任务书](PHASE_20_GOAL.zh-CN.md)和[验收索引](../PHASE_20_EXPERIMENTS.md)。


### Phase 21 · 逻辑 KV 缓存覆盖

复用 Phase 20 的压缩调度时间线，区分按权重与完整 KV 预留准入、已写入的逻辑位置与涉及的整页容量。保留单工作台、原生工程及离线边界；桌面可对照释放前后和 16 → 17 位置跨页。见 [GOAL](PHASE_21_GOAL.zh-CN.md)、[验收](../PHASE_21_EXPERIMENTS.md) 和 [交付记录](../PHASE_21_FINAL_REPORT.md)。

### Phase 22：前缀复用

在部署工作台内对照两种分块预填充。保留现有部署、报告与项目格式；不引入实际缓存、模型、文档或在线推理。任务与验收口径见 [GOAL](PHASE_22_GOAL.zh-CN.md) 和 [测试报告](../PHASE_22_TEST_REPORT.md)。本阶段独立草稿 PR，等待所有者审查。

### Phase 23：拓扑内故障修复

已合入的 [Phase 23](../PHASE_23_TOPOLOGY_REPAIR.md) 支持从容量故障定位设备、修改容量并重跑。

### Phase 24：部署失败后的多方案对照

在同次离线失败上比较六类单变量方案，确认、重跑、对账并可恢复本次配置。见 [GOAL](PHASE_24_GOAL.zh-CN.md)、[验收索引](../PHASE_24_TEST_REPORT.md)、[交付报告](../PHASE_24_FINAL_REPORT.md)。

## Phase 25：工作台体验整合

面向工作台上的部署导航、草稿与正式状态、诊断和资源往返。以 [完整 GOAL](PHASE_25_GOAL.zh-CN.md)、[操作手册](../PHASE_25_EXPERIMENTS.md) 及 [实测记录](../PHASE_25_TEST_REPORT.md) 为准。

## Phase 26 · 实验保存与复现

由用户主动收录并在工程 v7 写盘；以历史资源事实独立复算，也可预检后把输入带到当前场景。参见[完整 GOAL](PHASE_26_GOAL.zh-CN.md)、[实验手册](../PHASE_26_EXPERIMENTS.md)和[验收报告](../PHASE_26_TEST_REPORT.md)。

Phase 28 候选 · [多 GPU 请求调度](../PHASE_28_EXPERIMENTS.md)支持固定分片共同准入、三视角与工程 v9。见[验收记录](../PHASE_28_TEST_REPORT.md)。

Phase 27 已合入 main（PR #32，46a73b2）。[有序虚拟 GPU 分片](../architecture/MULTI_GPU_SHARDING.md)复用既有模型成本，按稳定设备 ID 独立核对；多卡不是实际框架支持或硬件性能承诺。


Phase 28 已通过审查并合入 PR #33：main f67a2e0；合并后 CI #50983737883 三项成功，旧交付报告保留历史状态。
Phase 29 在独立分支执行多 GPU 组合计划、逐卡隔离模拟、队列评价、报告 v5 与比较摘要 v3。见 [GOAL](PHASE_29_GOAL.zh-CN.md) 与 [验收索引](../PHASE_29_TEST_REPORT.md)。最终完成状态以交付报告及最末 CI 为准。

### Phase 30 · 多模型实例与请求路由

Phase 29 PR #34 已合入 main f43d1d0，[合并后 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51021187024) 三项成功。Phase 30 在独立开发分支实现实例绑定、共同驻留、同模型路由与异构服务、三策略、受限离线重派、可视化和 v10 历史。依据 [GOAL](PHASE_30_GOAL.zh-CN.md) 及 [验收记录](../PHASE_30_TEST_REPORT.md)；未完成最终验收前保持候选状态。不自动进入后续阶段。


### Phase 31 · 多主机部署与集群调度

Phase 30 已通过审查合并 PR #35，main 71f3f6a，[主线 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51232807303) 三项成功。Phase 31 依据 [GOAL](PHASE_31_GOAL.zh-CN.md) 在独立分支开发节点内局部资源、直连链路、请求交付、故障降级、四策略及 v11 独立复核。参见[测试报告](../PHASE_31_TEST_REPORT.md)，候选直到完整 P0 与远端最终 CI 成功前不标 PASS；不自动进入 Phase32。

- Phase 31：PR #36 已合并 main c54fe0b；[主线 CI 51375276463](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51375276463) 3/3 PASS。
- Phase 32：跨主机模型分片与离线流水线解码，连续层段、全卡原子准入、反馈依赖、故障与 v12；详见 [GOAL](PHASE_32_GOAL.zh-CN.md)。

### Phase 33 · 张量并行与集合通信

Phase 32 由 PR #37 合入 main（`3ace565b99ba6ba1455d5319ab718287fce64220`）。[PR](https://github.com/Polarzen/llm-deployment-lab/pull/37) · [主线检查](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51507222570)

Phase 33 已由 PR #40 合入 main（`04d5338`），交付有序卡组、逐 Rank 切分和共同准入、短向量集合演示、TP 度同源比较、方向串行与同步屏障、离线结算及 v13 历史复核。[任务书](PHASE_33_GOAL.zh-CN.md) · [架构](../architecture/TENSOR_PARALLELISM.md) · [实验手册](../PHASE_33_EXPERIMENTS.md) · [PR #40](https://github.com/Polarzen/llm-deployment-lab/pull/40)

### Phase 34 · 张量并行与流水线并行

Phase 34 已由 PR #41 合入 main（`ce3b39b`）。交付范围包括二维布置与独立来源、逐段几何及逐卡资源、同源窗口与四卡参照、共享方向及故障时钟、紧凑证据和工程 v14。HP01–HP12 为独立预期，完成状态见[逐项验收](../PHASE_34_TEST_REPORT.md)和[交付报告](../PHASE_34_FINAL_REPORT.md)。[PR #41](https://github.com/Polarzen/llm-deployment-lab/pull/41) · [任务书](PHASE_34_GOAL.zh-CN.md) · [架构](../architecture/HYBRID_PARALLELISM.md) · [实验手册](../PHASE_34_EXPERIMENTS.md)

### Phase 35 · MoE 专家并行与 All-to-All

以 Phase 34 合并提交 `ce3b39b` 为基线开发。P0 范围为同源四列放置、归属卡 KV、逐卡常驻与准入、逐层分发和回送、离线结算、工程 v15 及历史复算。EP01–EP12 已提供合成工程和本地实测。真实系统缩放、微软拼音与远端交付待验，见[验收记录](../PHASE_35_TEST_REPORT.md)及[交付状态](../PHASE_35_FINAL_REPORT.md)。[任务书](PHASE_35_GOAL.zh-CN.md) · [架构](../architecture/EXPERT_PARALLELISM.md) · [实验手册](../PHASE_35_EXPERIMENTS.md)

### Phase 36 · 专家复制与均衡

Phase 36 已由 PR #45 合入主线 `dbd781f`。专家工作台点击回归由 PR #47 修复并合入 `2f5dd2d`，为 Phase 37 开发基线。[PR #45](https://github.com/Polarzen/llm-deployment-lab/pull/45) · [PR #47](https://github.com/Polarzen/llm-deployment-lab/pull/47) · [点击回归说明](../EXPERT_POINTER_REGRESSION.zh-CN.md) · [任务书](PHASE_36_GOAL.zh-CN.md) · [架构](../architecture/EXPERT_LOAD_BALANCING.md) · [实验](../PHASE_36_EXPERIMENTS.md) · [验收](../PHASE_36_TEST_REPORT.md)

### Phase 37 · MoE 在线专家热度与动态重平衡（已交付）

同源批次流比较四种策略，按实际交付更新热度，使用同批回测评估批间零成本换表，v17 保存独立配置与冻结历史。PR #48 交付功能，PR #49 补齐最终验收与人工记录。主线 `bbc2882` 的 CI #230 三项通过，最终报告记录 30/30 项验收。[实验](../PHASE_37_EXPERIMENTS.md) · [架构](../architecture/EXPERT_REBALANCING.md) · [任务书](PHASE_37_GOAL.zh-CN.md) · [交付](../PHASE_37_FINAL_REPORT.md) · [PR #48](https://github.com/Polarzen/llm-deployment-lab/pull/48) · [PR #49](https://github.com/Polarzen/llm-deployment-lab/pull/49) · [CI #230](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52263594365)

### Phase 38 · MoE 专家权重迁移与重平衡成本（已交付）

专家工作台交付同源四列、有向队列与压缩分包、逐卡瞬时容量、停机和成本门槛、原子提交或恢复，以及 v18 冻结输入与独立复算。Phase 38 已由 PR #50 合入主线，主线 CI #233 三项通过。[PR #50](https://github.com/Polarzen/llm-deployment-lab/pull/50) · [主线 CI #233](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52492663968) · [逐项验收](../PHASE_38_TEST_REPORT.md) · [交付报告](../PHASE_38_FINAL_REPORT.md) · [任务书](PHASE_38_GOAL.zh-CN.md) · [架构](../architecture/EXPERT_MIGRATION.md) · [实验](../PHASE_38_EXPERIMENTS.md)

### Phase 39 · 张量并行与专家并行（TP+EP）混合推理（已合入主线）

以 Phase 38 的交付为基线。P0 包括同源二维分组、逐卡容量与整组准入、批量环与逐通道交换、逻辑交付和故障结算，以及 v19 历史的独立复算。以 TE01–TE12 的手算与可编辑工程对照实现，完成条件见 P39-01 至 P39-30。已由 PR #51 合入主线。[PR #51](https://github.com/Polarzen/llm-deployment-lab/pull/51) · [任务书](PHASE_39_GOAL.zh-CN.md) · [架构](../architecture/TENSOR_EXPERT_PARALLELISM.md) · [实验手册](../PHASE_39_EXPERIMENTS.md) · [交付报告](../PHASE_39_FINAL_REPORT.md)

### Phase 40 · 张量、流水线与专家并行（TP+PP+EP）混合推理（已合入主线）

在独立工作树从 Phase 39 草稿 PR #51 的 `c03f5839652c9d4e8a87bcaf630493849e616fd0` 开发。P0 包括八卡三维坐标、两段原子准入、三列 FIFO 与方向争用、交付和同刻故障结算、工程 v20 及独立复算。TR01–TR12 可对照手算、逐包观察和参考工程。P40-01 至 P40-30 按该阶段的受测构建验收，真实系统缩放与微软拼音独立于 Phase 39 记录。[任务书](PHASE_40_GOAL.zh-CN.md) · [架构](../architecture/TRIPLE_PARALLELISM.md) · [实验手册](../PHASE_40_EXPERIMENTS.md) · [逐项验收](../PHASE_40_TEST_REPORT.md) · [交付报告](../PHASE_40_FINAL_REPORT.md)

### Phase 41 · TP+PP+EP 流水线自动切点搜索与瓶颈分析（已合入主线）

承接 Phase 40 §14.2。固定八卡 TP=2、PP=2、EP=2 与 2–16 层，提供固定窗口的切点搜索、容量区间与见证、逐候选三列排程、按列排名与差值、瓶颈证据、取消隔离、确认写回切点、工程 v21 与独立复算。20 份 CS 来源共 72 个切点、216 个列结果（146 完成、33 受阻、37 中断）。PR #53 已合入主线 `c3efbce`，PR CI #241 与主线 CI #242 各三项通过。实现与人工受测头为 `8e64cae`，归档头为 `0ecf977`，最终证据与两份 ZIP 见 PR。逐项记录与交付报告保留归档时的 PARTIAL 状态。[PR #53](https://github.com/Polarzen/llm-deployment-lab/pull/53) · [PR CI #241](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52938616464) · [主线 CI #242](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52941472356) · [任务书](PHASE_41_GOAL.zh-CN.md) · [架构](../architecture/PIPELINE_CUT_SEARCH.md) · [实验手册](../PHASE_41_EXPERIMENTS.md) · [逐项验收](../PHASE_41_TEST_REPORT.md) · [交付报告](../PHASE_41_FINAL_REPORT.md)

### Phase 42 · 流水线切点与微批窗口联合搜索

以 Phase 41 合并后的 `c3efbce` 为基线。P0 在冻结的三维来源上穷举切点和有效窗口、逐窗核对容量、按列计算时间和峰值的 Pareto 前沿、按偏好推荐、解释四格收益、确认应用并保留可独立复算的工程 v22。20 份 JW 实测 330 格、990 个列结果。P42-01 至 P42-30 的交付状态以本阶段验收记录为准。[任务书](PHASE_42_GOAL.zh-CN.md) · [架构](../architecture/PIPELINE_CUT_WINDOW_SEARCH.md) · [实验手册](../PHASE_42_EXPERIMENTS.md) · [逐项验收](../PHASE_42_TEST_REPORT.md) · [交付报告](../PHASE_42_FINAL_REPORT.md) · [PR #54](https://github.com/Polarzen/llm-deployment-lab/pull/54)
