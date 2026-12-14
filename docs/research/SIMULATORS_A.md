# 模拟器源码审查（一）

2026-12-14 通过 GitHub 官方仓库 API 核对默认分支、提交、发布和递归文件树。三个递归响应均完整。通过固定 SHA 的 raw 或 GitHub Contents API 阅读 README、许可证、包清单以及下列核心代码和测试证据。功能判断来自静态审查。未运行外部程序、安装上游依赖、克隆候选仓库或下载权重。

## 候选比较

| 审查项 | SimuMax | Vidur | Opal |
| --- | --- | --- | --- |
| 官方地址与可访问性 | [MooreThreads/SimuMax](https://github.com/MooreThreads/SimuMax)，公开可读 | [microsoft/vidur](https://github.com/microsoft/vidur)，公开可读 | [IBM/opal-sim](https://github.com/IBM/opal-sim)，公开可读 |
| 实际默认分支和固定版本 | `main`，[4dcaae513ba7679d56c116a17cd4a691ec41e252](https://github.com/MooreThreads/SimuMax/commit/4dcaae513ba7679d56c116a17cd4a691ec41e252) | `main`，[abae7f63aa857300f5cdc6f5e0d27860cd24721b](https://github.com/microsoft/vidur/commit/abae7f63aa857300f5cdc6f5e0d27860cd24721b) | `main`，[143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e](https://github.com/IBM/opal-sim/commit/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e) |
| 维护迹象 | 未归档。默认分支最近提交 2026-05-11，最近正式发布 [v1.2](https://github.com/MooreThreads/SimuMax/releases/tag/v1.2) 也在当日 | 未归档。默认分支最近提交 2026-08-24，最新正式发布接口返回 404 | 未归档。默认分支最近提交 2026-10-22，最新正式发布接口返回 404 |
| 许可证 | Apache-2.0，按 [LICENSE](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/LICENSE) 正文确认，GitHub 元数据为 `NOASSERTION` | MIT，[LICENSE](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/LICENSE) | Apache-2.0，[LICENSE](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/LICENSE) |
| 技术栈 | Python、NumPy、pandas、SymPy，另有 Streamlit UI。[requirements.txt](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/requirements.txt) | Python、NumPy、pandas、scikit-learn、W&B。[requirements.txt](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/requirements.txt) | Python 3.11+、SimPy、NumPy、transformers。[pyproject.toml](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/pyproject.toml) |
| 核心模块 | 分布式训练的 [simumax/core/perf_llm.py](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/core/perf_llm.py)、[simumax/core/simu_runner.py](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/core/simu_runner.py)、[simumax/core/simu_memory.py](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/core/simu_memory.py) | 推理服务的 [vidur/simulator.py](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/simulator.py)、[vidur/scheduler/utils/memory_planner.py](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/scheduler/utils/memory_planner.py) 和 [vidur/execution_time_predictor/sklearn_execution_time_predictor.py](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/execution_time_predictor/sklearn_execution_time_predictor.py) | 推理平台的 [opal/core/environment.py](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/core/environment.py)、[opal/worker/vllm_worker.py](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/worker/vllm_worker.py)、[opal/llm_inference/roofline_inference_model.py](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/llm_inference/roofline_inference_model.py) |
| 物理 GPU | 静态分析和模拟示例走配置和数学模型。实测校准需要相应 GPU | 已有剖析数据可在 CPU 模拟。新增剖析需要 GPU | 模拟核心使用 SimPy 与解析模型，可由 CPU 运行。真实性校准和复现精度另计 |
| 模型权重 | 模拟示例读取模型、策略和系统配置，无权重加载步骤 | 模拟用模型参数配置与剖析 CSV，无 LLM 权重加载步骤 | 模拟用配置和解析估计，无 LLM 权重加载步骤。配置及特定工作负载的元数据获取需显式隔离 |
| 单机 | 能建模单机 GPU 拓扑和单卡配置，侧重训练策略 | 支持模拟单节点或单副本，能配置 TP 和 PP | 可在单进程模拟多节点模型，GPU、存储和路由仍可缩减为本地单节点场景。单 GPU 配置的实际运行未验证 |
| CPU/GPU 混合分配 | 未找到 LLM 推理的 CPU/GPU 权重分层或 RAM/VRAM 联合放置 | GPU 显存规划与 CPU 调度开销分开建模。未找到 CPU/GPU 权重放置 | 支持模拟 GPU HBM 与 CPU DRAM 等层级之间的 KV 迁移。未找到按层拆分权重并由 CPU/GPU 共同计算的入口 |
| 事件驱动 | 流水线任务、同步屏障、内存时间线。未找到推理服务级单步事件协议 | 有离散事件堆、请求生命周期、模拟时钟和事件导出 | 有 SimPy 事件、超时和协程，环境实现运行上限 |
| 虚拟终端 | 未发现，项目有分析脚本和 Streamlit 界面 | 未发现，提供模拟器命令行入口 | 未发现，提供模拟器命令行入口及 Web 界面 |
| 虚拟文件 | 未发现隔离的虚拟文件系统，示例使用宿主配置文件和输出文件 | 未发现隔离的虚拟文件系统，读取宿主 CSV，输出 JSON | 未发现隔离的虚拟文件系统，配置加载和结果写入走宿主文件系统 |
| 独立复用与集成复杂度 | 内存账本和时间线思路易独立实现。训练图、策略和校准整体集成成本高 | 事件队列模式容易独立实现。调度、统计、预测器和剖析数据整体集成成本高 | 单独研究解析公式和分层 KV 可行。事件环境、工作负载和缓存体系整体集成成本高 |
| 已知限制 | 训练激活缓存与推理 KV 缓存语义不同。计算和通信估时取决于覆盖范围及测量输入 | 推理时间依赖所选型号、拓扑和剖析数据覆盖。无数据时无法为任意自定义 GPU 可靠出值 | roofline 依赖峰值、效率和架构假设。默认加载路径可能联网，部分测试会主动读取 HF 配置 |
| 源码验证与建议 | 已阅读核心实现、运行示例、比较工具及硬件实测脚本。**Algorithm Reference** | 已阅读核心实现和 CI，递归树未找到单元测试套件。**Algorithm Reference** | 已阅读配置和核心事件实现及三类 pytest 测试。**Algorithm Reference** |

维护日期用于描述观察到的提交活动。单机表示虚拟拓扑，物理 GPU 表示模拟宿主机的运行依赖。

## MooreThreads/SimuMax

- [README 的能力范围](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/README.md#L22-L34)与 [轨迹示例构造](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/examples/simulator_trace_snapshot.py#L14-L32)把模型结构、并行策略、系统性能作为输入。示例加载内置小模型配置和 A100 系统配置。[PerfLLM.simulate](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/core/perf_llm.py#L3693-L3696)将模拟交给 [run_simulation](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/core/simu_runner.py#L22-L94)，后者组装流水线调度、模拟线程和屏障，并写出轨迹和内存产物。
- [SimuMemoryTracker](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/core/simu_memory.py#L170-L209)为每个 rank 初始化静态字节，随阶段分配和释放，并生成峰值与快照。可参考按资源分账和可追溯的时间线。训练阶段缓存需要按推理规则重新建模。
- [README 的测试命令](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/README.md#L189-L198)列出编译和示例验证。[ResultCheck](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simumax/testing/base_test_tool.py#L48-L79)是递归数值比较工具。递归树未找到独立自动断言套件或测试 CI。[GEMM 效率脚本](https://github.com/MooreThreads/SimuMax/blob/4dcaae513ba7679d56c116a17cd4a691ec41e252/simu_tools/efficency_test/test_gemm_efficiency.py#L46-L75)使用 PyTorch/MUSA 在设备上创建张量并实测，属于校准流程。

## microsoft/vidur

- [README 的单副本用例](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/README.md#L95-L119)展示型号、节点、并行度、轨迹输入和调度策略。[Simulator.run](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/simulator.py#L59-L80)从堆弹出事件、推进时间，把 handler 返回的事件入堆。[BaseEvent](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/events/base_event.py#L9-L59)定义优先级与公共事件接口。可用相同的时间推进和事件派生思想建立独立单步核心，并为同刻事件明确排序。
- [MemoryPlanner](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/scheduler/utils/memory_planner.py#L6-L51)用层头元数据和上下文长度计算 KV 预算，按流水线层数和张量并行得到每设备用量，并在设备容量中扣除参数内存。该规划针对部署副本，其精度和分片假设须重新验证后才能用于通用估算。
- [剖析输入解析](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/execution_time_predictor/sklearn_execution_time_predictor.py#L87-L108)将模型/SKU/网络映射到剖析 CSV。[剖析与模拟的硬件区别](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/docs/profiling.md#L33-L48)确认先在真实 GPU 剖析，然后用 CPU 模拟。建议只在后续引入可以追溯的校准数据；覆盖范围外的时延保持 Unknown。
- [上游 lint 工作流](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/.github/workflows/lint.yml#L1-L26)只执行格式与导入检查，递归树未找到模拟行为测试套件。README 引用的 `vidur/config/default.yml` 在固定提交的 Contents API 返回 404，配置以 [配置 dataclass](https://github.com/microsoft/vidur/blob/abae7f63aa857300f5cdc6f5e0d27860cd24721b/vidur/config/config.py) 为源码证据。

## IBM/opal-sim

- [README 的组件范围](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/README.md#L28-L40)说明工作负载、路由、模拟 worker、存储与 KV 缓存。[环境初始化](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/core/environment.py#L53-L106)构建 SimPy 时钟、随机源和各组件。[运行和时间上限](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/core/environment.py#L141-L205)给出按模拟时间运行以及墙钟限制。[模拟 worker 批次处理](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/worker/vllm_worker.py#L1110-L1169)以估算的处理时间推进 SimPy，并更新请求状态。
- [roofline 时间估计](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/llm_inference/roofline_inference_model.py#L201-L232)汇总 FLOP 与字节数，通过计算峰值和带宽推导时间。[前缀缓存迁移](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/worker/vllm_worker.py#L690-L723)建模 HBM 至 CPU DRAM 的迁移，[HBM/DRAM 案例](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/configs/RAG_KVCtiers-HBM-DRAM.json)提供配置证据。后续可参考容量、传输成本和缓存状态的表达。
- [配置加载](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/llm_inference/config_loader.py#L58-L111)优先读本地 `config.json`，缺失时取 HF 配置并写入缓存。[AutoConfig 元数据入口](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/opal/llm_inference/opal_model.py#L198-L216)另有 `AutoConfig.from_pretrained` 路径。Phase 0 采用显式提供的本地元数据，不接通这些加载器。
- 读取了 [设备时延、带宽和抢占测试](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/tests/test_device.py#L26-L110)、[运行上限测试](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/tests/test_wall_clock_cap.py#L16-L45)、[配置与参数/KV 估算测试](https://github.com/IBM/opal-sim/blob/143d14f9d6f7d7bb6b3c4985b6e6b499ed9a209e/tests/test_hf_model_configs.py#L24-L95)。最后一组标为 network，覆盖 Dense、MoE、MLA 等，属于上游测试源码证据，本次没有运行。

## Phase 0 路线

用标准库实现确定性的 FIFO 事件队列、模拟时钟、资源账本、配置到估算的溯源。参考 Vidur 的事件生命周期、SimuMax 的时间线和快照以及 Opal 的资源分层。三者均选 **Algorithm Reference**，当前无 Direct Dependency、Adapter Integration、Source Reuse 或 UI Reference。任何后续源码复用都要逐文件核对许可证、保留适用的版权及许可文本，并隔离真实校准和联网配置读取入口。
