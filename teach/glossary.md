# 术语速查

[回课程首页](README.md)

|用语|直白解释或易混项|首次讲解|
|---|---|---|
|模型、部署、推理（model, deployment, inference）|学到的规则；放入可用环境；让规则处理输入。模拟只演算，不实际推理|[00](chapters/00-start.md)|
|词元（Token）|分词后的一格；不能规定一汉字永远一格|[01](chapters/01-tokens.md)|
|上下文（context）|本次可参考的序列空间；8192 是词元数，不是字节|[01](chapters/01-tokens.md)|
|权重（weights）|训练得到并保存的数值；区别于本次临时缓存|[01](chapters/01-tokens.md)|
|虚拟 GPU、RAM|GPU 是虚拟显卡，RAM 是主机内存；与本机硬件无关|[02](chapters/02-workbench.md)、[03](chapters/03-memory.md)|
|并发（concurrency）|允许同时工作的请求上限；有空位仍可能没容量|[02](chapters/02-workbench.md)、[09](chapters/09-queue.md)|
|B / GB / GiB|4B 里的 B 指十亿；账单的 B 指字节；GB 是十进制、GiB 是二进制|[03](chapters/03-memory.md)|
|KV 缓存、FP16|保存先前位置计算所需的信息；FP16 在本例权重每参数占 2 字节|[03](chapters/03-memory.md)|
|需求、预算、差额、分配|请多少、能给多少、预算减需求、实际给了多少|[04](chapters/04-context.md)|
|拓扑（topology）|设备和有方向的连接；连反了并不等于正确连接|[06](chapters/06-topology.md)|
|对照变量（variable）|这轮刻意改变的唯一条件；其他条件记录并保持|[07](chapters/07-reproduce.md)|
|GQA / MLA；MoE|前两者用不同布局保存注意力相关信息；MoE 用部分专家处理一次输入，总参数不等于本步激活参数|[08](chapters/08-layout.md)|
|逻辑步（step）|算法顺序上的刻度，不是毫秒或秒|[09](chapters/09-queue.md)|
|准入（admission）|同时满足并发和所需容量后获准开始；到达并不等于开始|[09](chapters/09-queue.md)|
|预填充 / 解码（prefill / decode）|先处理已有输入，再逐步生成后续输出；T 是一轮工作预算|[10](chapters/10-prefill.md)|
|前缀 / 命中（prefix / hit）|相同开头；命中时跳过已可复用的这些位置，预留不等于命中|[11](chapters/11-reuse.md)|
|温度、种子（temperature, seed）|改变概率形状；固定可复现的伪随机抽样序列|[12](chapters/12-sampling.md)|
|LoRA / QLoRA|适配器训练，以及量化冻结底座的适配器训练；均只是本课的资源模型|[13](chapters/13-adapters.md)|
|复核（未复核 / 已复核一致）|打开只展示文件里保存的预期值；主动点「按原条件复算」且逐项相等，才在本次打开显示一致。重开回到未复核，复核不证明文件来源|[15](chapters/15-save-experiment.md)|
|分片、层向量、显式绑定（sharding, layer vector）|把总层数按有序设备 ID 分成几段，层向量逐项就是每卡的层数（如 17 / 15）。多卡拓扑中 GPU 总层数大于 0 时必须显式选卡并填正整层数；断开、禁用或改名不会换卡|[16](chapters/16-gpu-sharding.md)|
|设备有效压力、逐卡预算|本轮真正作用在该卡上的压力（同一故障只扣一次），与预留、其他占用一起逐卡扣除：预算 = max(0, 容量 − 预留 − 其他占用 − 有效压力)。设备不可用时预算未知，不是 0；合计够不等于每卡够|[16](chapters/16-gpu-sharding.md)、[17](chapters/17-multi-gpu-queue.md)|
|需求占比|某张卡的需求 D ÷ 该卡有效预算 A；A 为 0 B 或未知时不计算。可超过 100% 也不截断，失败行仍可显示但不进组内排名；比较用精确有理数，显示才舍入|[18](chapters/18-multi-gpu-sweep.md)|
|组合计划（.llmplan）|批量实验的离线输入文件，不是工程。v5 一次给出上下文 C、并发 P、有序层向量三组显式取值，最多 64 个组合；导入后先预览、显式运行，应用只改这三项|[18](chapters/18-multi-gpu-sweep.md)|
|报告与摘要|报告 v5 是只读结果，保留逐点、逐卡账单；摘要 v3 是两份 v5 报告按同一坐标并集对齐的差异（右减左）。两者都不能导回计划或恢复工程，缺项不补 0|[18](chapters/18-multi-gpu-sweep.md)|
|脱敏别名|报告与摘要把正式卡序写成 G0–G3、负载请求写成 R1–R32，代替真实设备名、路径、自定义模型 ID；只在本报告内有意义，不证明物理身份|[18](chapters/18-multi-gpu-sweep.md)|
|实例、副本|一台虚拟主机里一份独立的服务绑定：引擎设备、模型定义与修订、有序卡与分片。同模型多副本各付一份权重，但可共用同一张物理卡的容量|[19](chapters/19-instances.md)|
|共享物理池|多个实例的权重和 KV 都记在同一张物理卡上：该卡的预留、其他占用和压力只扣一次，各实例的占用相加后统一逐卡试放|[19](chapters/19-instances.md)|
|多实例路由|把 1–32 条合成请求按策略分给同主机 1–4 个实例；每次先逐卡试放，整组通过才提交。是只读模拟，不改正式部署，也不是真实负载均衡|[19](chapters/19-instances.md)、[20](chapters/20-routing.md)|
|轮询、最少活跃、资源感知|三种单机路由策略：轮询按模型游标循环；最少活跃选运行中尝试最少的实例；资源感知选试放后「占用 ÷ 有效预算」最大值最小的实例。并列取原序，三策略必须同源比较|[20](chapters/20-routing.md)|
|离线、重派|实例（或集群节点/实例）在指定逻辑步离线后，其活动尝试释放。第一次中断的请求可重新排队或从原入口整请求重发一次（重新预留完整请求），第二次中断终止；离线本身不立即释放实例权重|[20](chapters/20-routing.md)、[22](chapters/22-cluster-policies.md)|
|节点、集群|节点是一台独立的虚拟主机，有自己的 Workspace、设备、模型副本和本地资源；集群由 1–4 个节点与它们之间按方向配置的直连链路组成。卡、RAM、文件按节点计，在本章完整副本集群规则中不能跨主机分片或借用（另见第23章）|[21](chapters/21-cluster.md)|
|直连链路、带宽 B/步、延迟、返回等待|节点间每个方向单独启用、单独计费：带宽 b 以 B/逻辑步计（1–1,048,576），固定延迟 L 为 0–64 步，传输 T = L + ceil(4×Token / b)；每方向同一时刻只传一份，先排返回再排新输入。返回等待是结果算出后在返回方向排队等到的逻辑步数|[21](chapters/21-cluster.md)|
|网络开销优先|集群的第四种策略（只用于集群）：只比较当前可立即提交的候选，先取无竞争时 T_in + T_out 最小者，同值比活跃尝试数，再取原序；本地免传算 0。不是实测网络或吞吐|[21](chapters/21-cluster.md)、[22](chapters/22-cluster-policies.md)|
|流水线阶段、气泡|阶段把同一模型按全局层范围顺序放到多台主机，每段首卡还要放请求缓冲；权重和 KV 按层段函数计，任一段不满足驻留即整组阻断。气泡 = (nE − ΣBᵢ) / (nE)：n 为流水线阶段数，E 为每个请求从准入到末次计算完成/中断区间的并集长度，Bᵢ 是阶段 i 的实际忙步；E = 0 不适用。第 23 章整套规则自 Phase 32（main 3ace565）起可用，是合成模型，不是性能保证|[23](chapters/23-pipeline.md)|
|工程版本 v7–v15|外层版本按新数据选：v7 调度实验记录、v8 显式分片/多 GPU/轨迹 v6、v9 多卡调度记录、v10 路由记录、v11 集群配置与历史、v12 流水线（Phase 32）、v13 张量并行、v14 混合并行、v15 专家并行。没有新数据就按旧规则写出；删除最后一条相应数据后降回旧版本，已另存的原件不改写。旧客户端打不开新版本|[15](chapters/15-save-experiment.md)、[16](chapters/16-gpu-sharding.md)、[17](chapters/17-multi-gpu-queue.md)、[19](chapters/19-instances.md)、[21](chapters/21-cluster.md)、[23](chapters/23-pipeline.md)|
|Rank、TP（张量并行）|Rank 是实验组中从0开始的逻辑编号，物理卡由节点与设备ID唯一识别；TP每卡覆盖所有层，切完整头和通道，局部 H 向量须求和|[25](chapters/25-tensor-parallelism.md)|
|Reduce-Scatter / All-Gather / All-Reduce|分别为按块求和分散、按块序收集、两者组合使每卡得到完整归约结果；轮末同步提交|[25](chapters/25-tensor-parallelism.md)|
|TP + PP（混合并行）|先分连续层段，再对各段内矩阵做TP；段内环与段间交接可共享物理方向，下一段须全部激活到齐|[26](chapters/26-hybrid-parallelism.md)|
|EP、归属卡与执行卡|专家并行按专家放置选择执行卡，请求归属卡负责KV、共享部分与归位合并；专家权重无论被选中与否均常驻|[27](chapters/27-expert-parallelism.md)|
|Top-K、All-to-All|本规则用固定有序专家选择及合计10000的整数权重；矩阵按归属→执行聚包，回送转置，合并还原原选择顺序（不是All-Reduce）|[27](chapters/27-expert-parallelism.md)|
|物理方向、聚合包、屏障|同主机卡对与跨主机主机对分别映射，有序物理方向每次独占一包，反向独立；服务为延迟+逐包向上取整。屏障等全部必要成员/包完成|[25](chapters/25-tensor-parallelism.md)、[26](chapters/26-hybrid-parallelism.md)、[27](chapters/27-expert-parallelism.md)|
|倾斜比 / 局部性|专家执行卡最大负载除以所有卡平均负载（含空闲卡）；本地选择比例衡量局部性，二者及方向拥塞共同影响时间|[27](chapters/27-expert-parallelism.md)|
