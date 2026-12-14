# 本地硬件与模型适配

审查日期为 2026-12-14（香港时间）。通过 GitHub API 核对公开仓库、默认分支提交和递归树，读取固定提交的 README、许可证、核心源码及代表性测试。下表的 GPU 和权重要求针对容量估算路径，测试证据来自静态阅读。本次仅获取指定文本，未克隆仓库、下载权重或运行上游代码与测试。

## 候选矩阵

| 检查项 | llmfit | ModelFit | LLM Capacity Planner |
| --- | --- | --- | --- |
| 官方地址与可访问性 | [AlexsJones/llmfit](https://github.com/AlexsJones/llmfit)，公开可读 | [The-TechLab/ModelFit](https://github.com/The-TechLab/ModelFit)，公开可读 | [nemmusu/llm-capacity-planner](https://github.com/nemmusu/llm-capacity-planner)，公开可读 |
| 审查版本 | [`main` 提交](https://github.com/AlexsJones/llmfit/commit/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7) | [`main` 提交](https://github.com/The-TechLab/ModelFit/commit/01ae050828fc4c9e71bda18be2dd97ef32942c9f)，API 包版本 0.7.0 | [`main` 提交](https://github.com/nemmusu/llm-capacity-planner/commit/603bb9d271d1c691f9958cef04cbf972d4f3003b) |
| 维护状态 | 未归档，最近推送 2026-12-14 UTC | 未归档，最近推送 2026-07-17 UTC | 未归档，最近推送 2026-10-15 UTC |
| 代码许可证 | [MIT][llm-license] | [Apache-2.0][mf-license] | [MIT][cp-license] |
| 技术栈 | Rust 2024、serde、sysinfo，CLI/TUI/HTTP [依赖][llm-core] [README][llm-readme] | Python 3.11+、FastAPI、Pydantic、React/TypeScript [API 依赖][mf-api] [前端依赖][mf-web] | TypeScript、Node.js 22+、Vitest [依赖][cp-stack] [README][cp-readme] |
| 核心模块 | [硬件探测][llm-hardware]、[适配与估算][llm-fit] | [兼容性评估][mf-eval]、[KV 公式][mf-kv]、[放置策略][mf-placement] | [布局评估][cp-plan]、[并发容量][cp-capacity]、[KV 布局][cp-kv]、[权重元数据][cp-weights] |
| GPU / 模型权重要求 | 均可省略。可输入虚拟硬件档案，估算包含 CPU-only 路径。 [CLI][llm-cli] [适配源码][llm-fit] | 均可省略。估算可使用手填或样例硬件与静态模型目录，另有需要已安装模型的真实基准。 [README][mf-readme] [Ollama 基准][mf-bench] | 均可省略。估算使用内置目录或在线模型配置与张量头，模拟目标为支持的 NVIDIA GPU。 [README][cp-readme] [Hub 客户端][cp-hub] |
| 单机部署 | 支持单机规划，包括单 GPU 与 CPU-only。 [适配源码][llm-fit] | 支持单机模型建议及本地应用运行。 [README][mf-readme] | 支持单台服务器及单 GPU 的 GPU 容量规划。 [布局源码][cp-layout] |
| CPU/GPU 混合分配 | 有 `CpuOffload` 路径和 CPU/GPU 带宽估算，属于适配预测。 [适配源码][llm-fit] | 有 `HYBRID_GPU_CPU` 建议，判定分支用总需求与系统内存比较，未细分每层权重和 KV 的实际放置。 [放置策略][mf-placement] | 已审查的布局和容量计算面向 GPU 显存与 GPU 并行，未见 CPU offload 路径。 [布局评估][cp-plan] [布局源码][cp-layout] |
| 事件驱动模拟 | 已审查的适配路径是静态评分，未发现离散事件队列或模拟时钟。 [适配源码][llm-fit] | 已审查的建议路径同步返回评估，未发现离散事件队列或模拟时钟。 [兼容性评估][mf-eval] | 并发使用解析排队公式，未发现离散事件队列或模拟时钟。 [并发容量][cp-capacity] |
| 命令行 | 支持非交互 CLI、JSON 输出及 TUI。 [CLI][llm-cli] | 评估入口为 Web 和 HTTP API，未发现面向用户的容量估算 CLI。 [README][mf-readme] [API 包定义][mf-api] | 支持独立 CLI，含硬件、上下文及并发规划参数。 [CLI 解析][cp-cli] |
| 配置文件 | 支持 JSON 硬件档案。 [CLI][llm-cli] | 服务支持 `.env`，样例硬件和模型目录使用 JSON。 [配置源码][mf-config] [README][mf-readme] | 读取模型 `config.json` 或内置目录。未发现可载入部署场景的用户配置文件，计划参数通过 CLI 输入。 [CLI 解析][cp-cli] [README][cp-readme] |
| 核心独立复用及复杂度 | 存在独立 Rust crate，含硬件与 provider 等依赖。接入 TypeScript 需跨语言边界，复杂度高。 [crate][llm-core] [provider][llm-provider] | 可独立重写小型公式。直接搬用评估器需导入 Pydantic 契约、目录与策略，复杂度中。 [KV 公式][mf-kv] [兼容性评估][mf-eval] | 容量与部分字节计算可从 CLI 分离。接入 TypeScript 需移植或跨进程调用，并维护版本限定的校准数据，复杂度中至高。 [并发容量][cp-capacity] [权重元数据][cp-weights] |
| 许可证兼容性 | MIT 代码可与 Apache-2.0 工程组合，分发所用代码时保留 MIT 版权和许可文本。 [许可证][llm-license] | 同为 Apache-2.0。若分发衍生代码，按第 4 条处理许可证、修改标记、相关版权与存在的 NOTICE。 [许可证][mf-license] | MIT 代码可与 Apache-2.0 工程组合，保留 MIT 声明。随仓元数据涉及单独的来源条款，需逐项核查。 [许可证][cp-license] [数据许可索引][cp-data] |
| 推荐复用方式 | **Algorithm Reference**，虚拟硬件档案、CPU/GPU 资源区分及放置诊断 | **Algorithm Reference**，缺失输入、证据与原因码。**UI Reference**，内存分配展示 | **Algorithm Reference**，按张量元数据计权重、按引擎组织 KV 布局、分项容量解释 |
| 已知局限 | 校准回放限定可比较的 GPU 单请求，无法据此给 CPU offload 或并发预测背书。 [回放测试][llm-test] | Windows CIM 扫描保留 GPU 身份，但明确将不可靠的 VRAM 字段留待补充。通用 KV 公式假定等长 K/V，头维度由整数除法导出。 [Windows 扫描][mf-scan] [KV 公式][mf-kv] | 规划面向列出的 NVIDIA 卡，依赖特定 vLLM/SGLang 版本，跨型号性能需校准。缺失 KV 元数据时可回退到默认层数、KV 头数和头维度。 [README][cp-readme] [KV 源码][cp-kv] |

## 测试证据与实现选择

- llmfit 回放测试使用构造的硬件档案和内置历史数据，按芯片类别校验预测中位相对误差。它是上游对校准的回归测试，本次未复现其中的实测。核心包含可向 Ollama 发起模型拉取的 provider，Phase 0 不引入其 crate 或 CLI。 [估算回放测试][llm-test] [provider][llm-provider]
- ModelFit 的测试分别检查不完整架构返回未知、补齐结构后算出指定 KV 字节数，以及制品大小未知时给出原因码。这些契约适合本项目独立实现。上游基准适配器会请求真实 Ollama 推理端点，其 API 和基准路径不进入模拟核心。 [兼容性计算测试][mf-test] [Ollama 基准][mf-bench]
- Capacity Planner 的测试覆盖内存、速度、首 token 等待时间对并发的限制，以及全注意力与滑动窗口的 KV 布局。线上张量头读取包含 HTTP Range 路径，服务端忽略 Range 时，客户端读取上限内的前缀后取消其余流。Phase 0 使用本地元数据，避免网络读取和权重流。 [容量测试][cp-test] [KV 测试][cp-kv-test] [Hub 客户端][cp-hub]

Phase 0 采用标准库独立实现，使用虚拟设备的显式容量、带来源的模型元数据和整数 byte 计算，分别检查 RAM 与 VRAM。普通 MHA/GQA 的 KV 在输入完整时按 K/V、层数、上下文、KV 头数、头维度、缓存元素字节数及并发数计算，结构缺失或不支持时报告元数据或架构错误。权重文件大小等已公开元数据与按参数量和位宽得到的估算保留各自来源。统一状态消费计算结果并生成模拟事件。后续再按目标引擎和版本验证 offload 放置及性能校准。

[llm-readme]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/README.md
[llm-license]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/LICENSE
[llm-core]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/llmfit-core/Cargo.toml
[llm-fit]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/llmfit-core/src/fit.rs
[llm-hardware]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/llmfit-core/src/hardware.rs
[llm-test]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/llmfit-core/tests/estimator_accuracy.rs
[llm-cli]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/docs/cli.md
[llm-provider]: https://github.com/AlexsJones/llmfit/blob/fb7aea5ccaf9603d680e56801ed1e6b9bd7167f7/llmfit-core/src/providers.rs#L421
[mf-readme]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/README.md
[mf-license]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/LICENSE
[mf-api]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/pyproject.toml
[mf-web]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/web/package.json
[mf-eval]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/app/compatibility/evaluator.py
[mf-kv]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/app/compatibility/kv_cache.py
[mf-placement]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/app/compatibility/placement.py
[mf-scan]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/app/scanners/windows/gpu.py
[mf-test]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/tests/unit/test_compatibility_calculations.py
[mf-config]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/app/config.py
[mf-bench]: https://github.com/The-TechLab/ModelFit/blob/01ae050828fc4c9e71bda18be2dd97ef32942c9f/apps/api/app/benchmarks/adapters/ollama.py#L70-L86
[cp-readme]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/README.md
[cp-license]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/LICENSE
[cp-stack]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/package.json
[cp-capacity]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/planner/capacity.ts
[cp-plan]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/planner/plan.ts
[cp-kv]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/model/kv.ts
[cp-weights]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/model/weights-exact.ts
[cp-cli]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/cli/args.ts
[cp-test]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/test/planner/capacity.test.ts
[cp-kv-test]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/test/model/kv.test.ts
[cp-data]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/licenses/index.json
[cp-hub]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/hub/client.ts#L231-L253
[cp-layout]: https://github.com/nemmusu/llm-capacity-planner/blob/603bb9d271d1c691f9958cef04cbf972d4f3003b/src/planner/hardware.ts
