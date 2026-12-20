# 推理框架和资源规则 · Simulation

## 固定参考与 Lab 范围

资料核对：2026-12-17（北京时间）。

|选择器 ID|参考|能力、限制与证据|
|---|---|---|
|llama.cpp|[v1.1.1](https://github.com/ggml-org/llama.cpp/releases/tag/v1.1.1)|传统规则与受限 llama-server 子集。CPU、部分 GPU 层和受支持 KV 转换保持历史行为。|
|ollama|[v0.40.22](https://github.com/ollama/ollama/releases/tag/v0.40.22)|传统规则与受限 Ollama 子集；不下载或启动真实服务。|
|vllm|[v0.35.0](https://github.com/vllm-project/vllm/releases/tag/v0.35.0)、[引擎参数](https://docs.vllm.ai/en/stable/configuration/engine_args/)|模拟规则 vllm-block16-v1。固定块大小 16 是 Lab 假设，不复制后端默认值或调度。|
|sglang|[v1.0.0](https://github.com/sgl-project/sglang/releases/tag/v1.0.0)、[服务参数](https://docs.sglang.io/docs/advanced_features/server_arguments)|模拟规则 sglang-token-v1。只核算逐 Token 槽位，不模拟 RadixAttention、缓存命中或预留整个池。|
|deepinfer|[固定快照 cdd32f0](https://github.com/deepseek-ai/DeepInfer/blob/cdd32f0ce5827ccdb817745d961d27c5353ec61e/README.md)|仅预检。对照 DeepSeek-V4.1-Flash 与 NVIDIA SM100 或 Ascend 950 + aarch64。上游列出 Attention DP、均衡 CP、MoE EP、EPLB、DSpark、异步调度；当前 Lab 均不模拟。快照列出的完整服务尚需完整 KV 缓存系统、VE/Prefill/Decode 分离和跨副本负载均衡。|
|tensorrt-llm|[v1.3.0](https://github.com/NVIDIA/TensorRT-LLM/releases/tag/v1.3.0)、[NVIDIA 文档](https://nvidia.github.io/TensorRT-LLM/)|仅预检。加速器、模型与精度按后端核实；没有统一的产物假设。通用 GPU 不提供 NVIDIA 型号证据。|

vLLM 的 block-size、max-model-len、max-num-seqs 分别涉及块粒度、逻辑长度和调度并发。SGLang 的 context-length、max-running-requests 与 max-total-tokens 分属长度、调度和池预算；这些不是 Lab 的一一映射，也不引入真实分层缓存。参考版本不是已安装软件或实时支持保证。当前项目的合成、参考 Qwen 或自定义名称均不能证明 DeepInfer 官方模型兼容。两套内置参考不能套用到项目中，匹配只说明资料条目与内置样本一致。真实后端、驱动、运行时缓冲、真实服务容量、吞吐和延迟始终 Unknown。

## 计算与证据

四个可模拟 ID 走同一个 Workspace 和 Lab 状态机。新增两者要求唯一启用主机、唯一已挂载启用 GPU、完整模型层、FP16 权重、F16 K/V。MHA、GQA、MQA 只取已验证几何，不从名称推断。虚拟登记检查实际 RUNS_ON 目标，不联网。登记旧条目的历史标记保持原样，不自动把既有部署切换成新引擎。

设 C 为逻辑上下文、P 为并发、L 为模型层、Hkv 为 KV 头数、D 为头宽。K = 4 × L × Hkv × D B；W = 2 × 参数量 B。vLLM 的 N = 16 × P × ceil(C/16)，每条序列独立取整，填充 N−C×P；SGLang 的 N = C×P。GPU 需求 = W+N×K；A 为实际生效的虚拟容量扣除预留、其他 owner 和压力后的预算。SGLang 在 A ≥ W 时展示 floor((A−W)/K) 上限，未知或权重已超时不出负数。需求不等于实际新增，失败不提交部分分配。预算恰满仍属模拟通过，未知不作为 0 B。

[框架计算](../../src/inference-frameworks.ts)供预检、运行、容量逆查、重放和批量复核共享。资源检查、故障注入、归属、释放和事件编号保持原管线。新证据加在既有事件，旧轨迹不插入新事件。预检、参考样本和未应用草稿不写项目。缩放或查看 OS 登记不会自动修改部署。

禁止真实 GPU/NPU 探测、联网、模型权重、真实服务、训练与宿主命令；不模拟 MLA、MoE、前缀复用、多 GPU 或真实缓存调度。

## Phase 17 扩展

vLLM 与 SGLang 的同一槽位规则用于合成 MoE/MLA，但每槽按模型几何选择公式。MLA 不支持旧引擎、部分 GPU 层或混合精度。只读 DeepSeek-V3 参考不改变 DeepInfer 的模型身份检查。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：共享前缀规则

`shared-prefix-v1` 只用于同一合成部署、单 GPU 全层 FP16 的 vLLM 与 SGLang。vLLM 粒度 16，SGLang 粒度 1；不改变原有框架标识或其余能力。C 为上下文、P 为并发、S 为声明公共前缀、B 为分配粒度。D=B×ceil(C/B)，E=B×floor(S/B)，N₀=P×D，N=N₀−(P−1)×E，U=P×(D−C)，R=S−E。R 已含在私有槽，填充不是 N−P×C。

2026-12-17 核对 [vLLM 前缀缓存设计](https://docs.vllm.ai/en/stable/design/prefix_caching/)、[SGLang HiCache](https://docs.sglang.io/docs/advanced_features/hicache_design) 和任务书固定版本实现。这些来源说明块与前缀组织；Lab 的粒度、预算及结果是明确的合成假设，不保证任何真实版本的行为、缓存命中或性能。

Phase 27 候选：[有序虚拟 GPU 分片](MULTI_GPU_SHARDING.md)复用既有模型成本，按稳定设备 ID 独立核对；多卡不是实际框架支持或硬件性能承诺。
