# Resource estimates · Simulation

The simulator uses integer bytes. GiB is 2³⁰ bytes, while decimal GB is 10⁹. The event panel and resource evidence panel expose byte values; adding display units never changes the ledger.

## Evidence boundaries

- **Model metadata** describes geometry and parameter counts, with its recorded source. Built-in educational inputs are Synthetic. Imported metadata represents what the user supplied and does not certify a checkpoint.
- **Encoded tensor payload** requires a complete manifest and supported block layout. Headers and file alignment are separate. The Q4_0/Q8_0 exercise is a pure-number example; it does not change runtime weight or cache precision.
- **Container file bytes** are independent of runtime resident estimates. Only a known synthetic container rule is charged to virtual storage. Unknown real-file bytes cause no storage reservation and limit the meaning of a memory-only pass.
- **Runtime resident estimates** model uniform FP16 or ideal INT8 weights and full-window FP16 keys and values. Unknown: runtime workspace, allocator fragmentation, driver overhead, latency, throughput, and unsupported attention mechanisms. No calibration is claimed.

## E05 and E07 independent checks

For the synthetic 32-layer, 32-query-head models (head width 128), identical 4-billion-parameter FP16 weights give 8,000,000,000 B. At context 4096 and parallel 1, KV uses 2 × 32 × KV heads × 128 × 2 × 4096 B. The expected values for 32, 8 and 1 KV heads are 2,147,483,648 / 536,870,912 / 67,108,864 B. Parallel 2 doubles each KV size without changing the weights. These checks use the same Workspace and Lab as the desktop.

For the synthetic GQA case, a 16-of-32-layer split needs 4,268,435,456 B in each pool, compared against capacity minus independently configured reserves and unrelated allocations. The E07 fixture reserves 100 B in each pool and allocates another 23 GPU B and 37 RAM B to an unrelated virtual engine. Gross exact capacities are 4,268,435,579 B and 4,268,435,593 B respectively. Subtracting 1 B in both pools gives two failures without committing either new allocation. Stopping the run preserves the other owner's allocations.

## Phase 3 分项与反查

教材模型以每层每序列每 token 的 K 和 V 连续行分开计算。行宽 8×128=1024；FP16 为 2048 B/行，Q8_0 为 32×34=1088 B/行。K 或 V = 层数 × context × parallel × 各自行字节。双 Q8_0 的每 token 全层成本 69,632 B；总权重仍由已有 precision 计算。核对适用域及手算见 [研究登记](../research/RESOURCE_EVIDENCE.md)。

GPU/RAM 含各自总量、保留量和其他所有者，压力只在共享 checkResources 中扣一次。分层按旧版整数分摊，余数留 RAM；两池检查全通过后才记账。虚拟存储单独检查；缺乏文件证据不是 0 B。失败展示需求，但当前服务分配仍是零。

反查固定其他输入，用同一 allocate+checkResources 探测候选。两个内存需求随 context 非递减，故上界二分；复杂度 O(log 模型上限)，不运行每个 token 的时间线。N 与 N+1 分开验证；已知的非内存阻塞优先分型，存储 Unknown 则只报告内存。不包含真实权重驻留、引擎缓冲、拨页、网络、驱动或吞吐。


## Phase 16

Phase 16 adds the exact per-sequence vLLM block round-up and SGLang token-slot rule. Both call the same cache byte core as direct runs and capacity probes. The two formulas can agree at aligned lengths. Neither models runtime or quantized KV; see [inference framework rules](INFERENCE_FRAMEWORKS.md).

## Phase 17 扩展

MLA 分别保存潜在缓存字节及位置键字节；传统 K/V 证据位不用于承载这两个分量。GPU 需求按全权重与缓存相加，账本分配与估算需求分开。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：物理槽和两类反查

先按框架算物理槽 N，再按模型几何计算每槽 K。传统 FP16 的 K/V 与 MLA 的压缩向量/位置 Key 分别乘 N，权重只驻留一次。对照差为 (P−1)×E×K；当前需求是权重加物理缓存，不等于失败后新增分配。采用整数字节，无法安全表示的无共享对照单独标记。固定 C、P 二分最小 S；固定 S、P 在 [max(1,S),模型上限] 二分最大 C，并用正向检查回代边界。

8 GiB 虚拟预算，MoE MLA · 4B，K=36,864 B，8192×2：关闭共享需 16,384 槽，差 14,045,184 B；SGLang 381 恰满，vLLM 384 余 110,592 B。S=4096 节省 150,994,944 B；固定它时最大上下文分别为 10049、10048。


Phase 19 固定批次与连续批处理的活动集合账单及离线范围见[请求调度](REQUEST_SCHEDULING.md)。

Phase 21 的 U（写入并集）与 V（已触及的页容量）是从预填充调度读出的合成指标。它们不抵扣完整预留 R 或任何权重、预留、压力等预算项。vLLM 的整页容量和 SGLang 的逐槽布局均使用模型给出的 K，不能作为真实硬件分配、安全或容量承诺。规则和证据见 [请求调度](REQUEST_SCHEDULING.md#phase-21只读-kv-覆盖)。

### 前缀复用与 KV 驻留

有活动请求时完整预留仍是 R = E + Σ(Qᵢ − E)，与是否命中无关。发布后无活动但实验尚未结束，右侧 R = U = V = E，单独显示 E × 每槽字节；有活动时不重复收费。覆盖使用 Xᵢ = Hᵢ + pᵢ + max(yᵢ − 1, 0)，取公共段并集再加私有部分。末边界先回收私有预留、再清空公共段、最后释放权重。字节为合成资源账本的精确计算，不代表真实硬件保证。

## Phase 24 repair comparison

Each option is derived independently from the latest verified failure snapshot. Candidate selection does not run the live queue or change the ledger. The preview uses the same deployment preparation, per-pool budget rules and simulation as the normal Run path. Fixed-prefix context and parallelism are searched only in known monotone domains, with a fresh check at the next point. Weight and KV shares are rounded independently and complementary GPU/RAM shares sum exactly. An unmounted pool, an unchecked pool and an unknown file payload are distinct. For a ready preview, only evidence-backed signed margins and allocations can be compared to the executed simulation.

For a deficient pool, the minimum total capacity covers demand, reserved bytes, existing allocations and all applicable pressure. Available bytes are clamped at zero, so the shortfall alone can understate the increase needed. This threshold applies to that pool only. Each other pool must still pass independently.

A successful confirmation sends one versioned input change and then one normal start. Reconciliation checks the actual ledger by allocation kind as well as by pool. A weight discrepancy cannot cancel out a KV discrepancy. The ephemeral restore receipt is scoped to that workspace and run. It cannot override unrelated later changes or persist to a project. See [the Phase 24 experiments](../PHASE_24_EXPERIMENTS.md).

Phase 27 候选：[有序虚拟 GPU 分片](MULTI_GPU_SHARDING.md)复用既有模型成本，按稳定设备 ID 独立核对；多卡不是实际框架支持或硬件性能承诺。

Phase 32 逐节点独立核对物理池，每卡 W_d 与 k_d 由全局区间得到，每请求缓冲 V=2H 仅放在各段首卡。完整虚拟文件每节点保留，CPU 卸载为 0，真实运行额外成本 Unknown。参见 [PIPELINE_PARALLELISM](PIPELINE_PARALLELISM.md)。

## Phase 33 · TP 逐卡预算

TP 每卡账单包含可切分的矩阵权重、完整的教学复制项、本地 KV 头产生的槽成本、H 个 FP16 元素的原位向量，以及多卡时一个接收临时块。参与节点各计一份已建模的完整虚拟文件。驻留和请求准入按实际入组卡逐一核对，可以比较单卡驻留失败而多卡可用的情况。详见 [张量并行架构](TENSOR_PARALLELISM.md) 和 [TP06 算例](../PHASE_33_EXPERIMENTS.md#tp06--单卡放不下两卡的共同准入只差-1-b)。

## Phase 34 · 跨阶段逐卡账单

混合并行先按连续层段分配可切分参数与复制余量，再在段内切分前者、复制后者。KV 取本段层数与本地 KV 头，激活和集合临时块在一条请求的各位置间复用。跨阶段发送使用已计的完整激活，每条方向消息单独计实发。常驻与请求准入逐卡检查并共同提交，最后位置在末段完成时释放请求增量，最终反馈完成时归还窗口。[混合并行架构](HYBRID_PARALLELISM.md)

## Phase 35 · 专家常驻、交换区和归属卡

专家并行的逐卡常驻为共享权重、该卡专家权重及固定交换区，未选中的专家仍计入。活动行只在归属卡增加对齐后的 KV 与源向量、回送结果工作区，远端计算不复制 KV。逐卡账单分别展示常驻差额、单行空闲差额和当前准入差额，未成功的试放独立于实际峰值。[专家并行架构](EXPERT_PARALLELISM.md)

## Phase 36 · 静态额外专家权重

逐卡 W=2C+sΔ，Δ=2MNe；全组整数合计按 BigInt 展示。只对归属卡扣一次 J；固定交换区不因复制而增大。静态阻塞不产生实际常驻，永久拒绝与 FIFO 等待分开。详见 [专家负载均衡](EXPERT_LOAD_BALANCING.md)。

## Phase 37 · 批间布局与容量

候选规划先检查新表稳定常驻与固定交换区，再对刚结束的批次隔离回测 KV 准入与 FIFO。候选常驻放得下但空闲容量欠一条请求 1 B 时，整批回测仍不可比。增删字节按额外权重记录。批间零成本替换先将双份驻留峰值和搬运用时留给 Phase 38。[动态重平衡架构](EXPERT_REBALANCING.md) · [RB07 手算](../PHASE_37_EXPERIMENTS.md)
