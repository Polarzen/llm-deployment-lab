# Simulation · 资源计算与事件

[domain.ts](../../src/domain.ts) 定义两个合成 Dense Transformer 样本，固定 40 亿参数、32 层、hidden 4096、32 个查询头、每头 128 维、最大上下文 32768。dense 使用 32 个 KV 头，gqa 使用 8 个。参数量为独立实验输入，不从形状反推真实模型结构。缺字段报 MODEL_METADATA_MISSING，拒绝 MLA、MoE 和未建模精度。当前只接受目录中的 ID。

## 数值约定

|分类|本次含义|
|---|---|
|Exact Metadata|配置和合成目录的原值，精确性仅针对输入|
|Analytical Estimate|下列推导的需求、容量判定和模拟分配|
|Calibrated Estimate|预留给有设备、版本、数据与误差范围的校准。当前没有|
|Unknown|激活、运行时缓冲、存储需求、性能与未建模后端行为。未纳入合计|

- 权重 W = 参数量 × 每参数字节。均匀 FP16 为 2，理想化 INT8 为 1，不计缩放、零点、混合张量、对齐或文件头。
- 对每层每序列保存两份 [K/V 张量](https://huggingface.co/docs/transformers/en/cache_explanation)。KV 字节 K = 2 × 层数 × KV 头数 × 每头维数 × 2 × context × parallel。缓存始终 FP16，按每个请求填满窗口、不共享前缀计算。默认 GQA 每 token 131072 B，4096 个 token 共 536870912 B，MHA 为四倍。
- 每个分项 X 各算一次 floor(X × gpuLayers / layers)，两项相加是 GPU 需求，W + K 减去 GPU 需求为 RAM 需求。整数分配中间量使用 BigInt。假设各层等大，不包含真实引擎的输入输出层例外、映射文件驻留或自动回退。
- 1 GB = 1,000,000,000 B，1 GiB = 1,073,741,824 B。以非负安全整数字节比较，恰好相等可容纳。parallel 限 1 到 65536，属于模型计算范围保护，未验证实际引擎支持。容量由实验指定为可用预算。

## 事件推进

[Lab](../../src/lab.ts) 初始队列依次校验配置、解析合成目录、计算 W、计算 K、比较双池。这五步每次弹出一个任务，执行后才生成带 mode、id、timestamp、source、target、type、before、after 和 diagnostic 的事件。诊断记录输入、规则、假设或未知项。时钟为从 1 开始的逻辑步数，不能换算为毫秒。

检查成功才排入 SIMULATED_SERVICE_READY 并在该步占用资源。失败按 GPU、RAM 顺序排入对应的 MEMORY_EXCEEDED 事件，双失败保留两条且占用均为零。队列耗尽后 step 返回 undefined。run(callback) 每步后调用回调，可调用 pause 停在事件边界，再次 run 继续。CLI 同步执行，命令之间可单步观察，不能在一次同步 run 中途键入打断命令。

快照是配置副本。重启清零时钟、事件和分配，规则不读取系统时间或随机源，相同输入可深比较全部事件。见[状态测试](../../tests/lab.test.ts)与[参考实验](../../examples/scenarios.ts)。

## Phase 13 · 部署诊断

启动、单步和直接命令共用既有模拟动作。只有成功提交进入 failed / ready 后才在该工作区追加一次，最多两条。直接命令读取生效的 settings，轨迹超限时限制对照。启动拒绝、回滚、暂停、取消、停止和重复查看不追加。检查余额取 RESOURCE_CHECK_COMPLETED 的 availableBytes 减 requiredBytes，精确整数 B，零为恰满。压力已反映在可用量内，不能重复扣除。用既有 allocate 规则拆分权重和 KV，用提交前后引擎所有者的新增条目核对实际提交。不可用、未检查、未知文件大小、未挂载和零分开处理。比较要求相同池身份、模型、布局及规则，结果只说明差异。

## Phase 14 · 运行归属与独立对照

新运行在 Workspace 接受从 idle 开始的动作或原子引擎命令后更换会话内 runEpoch，退出至 idle 也使旧选择失效。继续、暂停及推进沿用本次上下文。拒绝或回滚不提交。界面按工作区、场景会话、runEpoch 隔离事件选择，完成后显示原 serial 与事件号。终态仅滚动一次，保留当前输入焦点。设备来源和事件来源分别记录，失效时返回可见摘要或工具栏。

原始检查事件不改动。未挂载池忽略占位 0/0，标记预算不适用。不可用、未检查、文件大小未知分别解释。可用且已检查的绑定池才报告差额及恰满。旧账本、模拟需求和新增分配按各自时点展示。

每次断开后，仍对已有失效标记的记录累积丢失的绑定边。全局失效继续禁止历史跳转。数值比较逐池验证本池 CONTAINS、共同 CPU 与 OS 关系、RUNS_ON 和 LOADS。容量要求连续身份、完整记录和两次容量值。预算另要求模型、布局、规则与有效检查均匹配。重用 ID 不恢复连续性。记录仍限两条，不改变调度、原子提交、项目、轨迹或资源公式。

## Phase 15 · 查看一次终态与只读历史

工作台按工作区对象独立记住已对齐的运行编号，来回切换 A/B 不重放旧终态。事件筛选只改视图；隐藏事件可用原筛选下的返回入口。对照按已有连续性证据展示失效关系和不可比原因；重接不能修复历史证据。历史原关系及原 ID 继续可查，不追加字段到项目/轨迹。


## Phase 16

New frameworks use the same stage numbers, fault and transactional reservation behavior. The existing KV_CACHE_ESTIMATED and RESOURCE_CHECK_COMPLETED events carry engine-specific evidence only for the new rules. The budget inverse uses the same candidate arithmetic. No extra event or runtime process is added.

## Phase 17 扩展

新增架构复用既有阶段顺序。权重事件、缓存事件扩展专有证据；失败不提交资源。最近两次历史保存独立模型快照，不用新草稿替换历史。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：事件与账本

正 S 在既有 KV 估算事件中补充固定规则和槽位证据，资源检查使用实际物理槽。成功只提交一次权重与物理 KV，失败不提交，停止仅释放该运行所有者。不为预检或试算单独开启运行；最近两次运行各自保留快照，只有其他输入、预算和已命中故障相同才能仅归因于 S。


Phase 19 固定批次与连续批处理的活动集合账单及离线范围见[请求调度](REQUEST_SCHEDULING.md)。
