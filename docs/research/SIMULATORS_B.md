# 推理模拟器调研（二）

2026-12-14 通过 GitHub API 核验三个官方公开仓库、默认分支提交和完整 Git 树，并静态读取固定版本的 README、许可证、核心实现和代表性测试。表中 GPU 和权重要求指模拟入口本身。涉及硬件测量、采集和校准的流程另行注明。本次未运行上游程序或测试，未下载模型权重。Phase 0 采用独立标准库实现，表中复用建议仅供后续阶段评估。

| 核验项 | inference-sim（BLIS） | mlsys-simulator | inference-lab-web |
| --- | --- | --- | --- |
| 官方地址及可访问性 | [公开仓库][blis]，API 和固定提交文件可访问 | [公开仓库][ml]，API 和固定提交文件可访问 | [公开仓库][web]，API 和固定提交文件可访问 |
| 实际检查日期 | 2026-12-14 | 2026-12-14 | 2026-12-14 |
| 默认分支及提交 SHA | [main · ba28645b4782be5186ab192bff5fdea159001294][blis-pin] | [main · 557a77598b679d73769b4b3fdbe6994cf6642ebd][ml-pin] | [main · e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3][web-pin] |
| License | [Apache-2.0][blis-license]。模型目录另有[第三方许可说明][blis-notice]，应按文件核验 | 未选定。GitHub 无 SPDX 标识，完整树未见许可证，项目元数据明确说明当前未授权开源复用。[项目元数据][ml-project] | 前端 [MIT][web-license]。锁定的 WASM 包 0.2.1 在 [npm 元数据][web-npm] 标识 MIT。 |
| 维护状态 | 未归档，固定提交日期 2026-12-12，仓库有 [CI 配置][blis-ci] | 未归档，固定提交日期 2026-11-24，元数据标为 Alpha，有 [CI 配置][ml-ci] | 未归档，固定提交日期 2026-11-27，仓库记录最后推送为 2026-12-12。固定树未见项目测试或 CI 工作流。[提交树][web-pin] |
| 技术栈及核心位置 | Go CLI，`sim/` 驱动事件，`engines/` 内嵌 vLLM、SGLang 的 Go 模拟实现，`substrate/` 提供契约、目录和成本核。[README][blis-readme] · [驱动][blis-driver] | Python ≥3.11，核心运行时无第三方依赖。显式内存规划和事件驱动分别位于 `mlsys_sim/memory.py`、`mlsys_sim/event_driver.py`。[项目元数据][ml-project] · [内存][ml-memory] · [事件驱动][ml-event] | React 19、TypeScript、Vite、Chart.js。前端用 Web Worker 调用外部 Rust/WASM 模拟核心，注册表锁定 `@doublewordai/inference-lab@0.2.1`。[依赖锁][web-lock] · [Worker][web-worker] |
| 是否需要 GPU / 权重 | 模拟路径均不需要，场景使用目录和成本模型。README 声明运行时无抓取，部分独立验证任务比较上游引擎行为。[README][blis-readme] | CPU 模拟路径两者均不需要，支持导入 JSON 模型几何。可选实机证据采集和 vLLM 插件属于独立路径。[README][ml-readme] · [项目元数据][ml-project] | 已读前端路径两者均不需要，传递 JSON 数值配置并初始化 WASM 资产。已读公开核心源码使用模型结构和硬件规格估算。[Worker][web-worker] · [核心 README][core-readme] |
| 单机模拟 | 支持在 CPU 上本地执行，模拟拓扑支持单节点与多节点。此处的模拟节点由场景定义。[README][blis-readme] · [示例场景目录][blis-scenario] | 支持一台主机执行，可建模单 GPU、单机 TP，以及 PP 或多副本拓扑。[README][ml-readme] | 支持浏览器本地运行，界面可指定单 GPU 参数或 TP。公开核心另有多节点建模，锁定包对应的拓扑范围未核实。[界面][web-app] · [核心 README][core-readme] |
| CPU/GPU 混合分配 | 部分支持，建模 GPU KV 块及 CPU 等缓存层的 KV offload。未发现面向部署教学的通用 CPU RAM／GPU VRAM 权重层分配器。[KV offload][blis-kv] · [README][blis-readme] | 部分支持，GPU 显存按 rank 预算，支持有容量限制的主机 KV swap 和双向 DMA。未发现通用权重层 CPU/GPU 分配器。[内存][ml-memory] · [配置校验][ml-config] · [集成测试][ml-mixed] | 已核验前端字段用于 GPU 显存、带宽、TP 和 KV 容量。公开核心 README 提到分层 KV 及互连，锁定包的 CPU/GPU 分配能力未证实，前端未见权重 offload 输入。[界面][web-app] · [核心 README][core-readme] |
| 事件驱动 | 是。事件堆按模拟时间、优先级、插入序号排序并由驱动执行。测试覆盖同一时刻到达合批、空闲停止及 PP 重叠。[队列][blis-queue] · [驱动测试][blis-test] | 是。`next_event` 和 `advance_one` 支持按虚拟时间推进，测试覆盖截止边界、时间／事件预算和单副本、PP、多副本的一致性。[事件驱动][ml-event] · [事件测试][ml-test] | Worker 订阅 WASM 的进度回调，公开 Rust 核心另有 `BinaryHeap<TimedEvent>`。UI 提供速度与取消，取消通过终止 Worker，未见逐事件暂停、单步或快照恢复接口。[Worker][web-worker] · [界面][web-app] · [核心事件堆][core-engine] |
| 命令行 | 有 `blis run`、`replay`、`estimate` 等宿主 CLI，未发现受控交互式 Deployment Shell。[README][blis-readme] | 有 `mlsys-sim simulate`、`predict` 等宿主 CLI，未发现受控交互式 Deployment Shell。[CLI][ml-cli] | 前端有 npm 构建命令和浏览器控制，不提供模拟 CLI。独立 Rust 项目文档有宿主 CLI。[依赖及脚本][web-project] · [核心 README][core-readme] |
| 配置文件 | 有 Scenario YAML 和 JSON Schema。未发现项目内隔离虚拟文件系统。[示例场景目录][blis-scenario] · [README][blis-readme] | 有 JSON/TOML，YAML 需 PyYAML。文件入口读取宿主路径，未发现隔离虚拟文件系统。[配置加载][ml-config] | 界面可生成 TOML 和 URL 配置差异，Worker 接收 JSON。未发现项目内虚拟文件系统。[界面][web-app] · [Worker][web-worker] |
| 可否独立复用模拟模块 | 有模拟包与引擎契约，独立接入仍需兼容目录、输入、嵌入式路由和 Go 依赖。[README][blis-readme] · [Go 依赖][blis-mod] | 技术上可由 Python API 调用，公开源码当前缺少复用授权。[README][ml-readme] · [项目元数据][ml-project] | UI 与计算通过 Worker 消息连接，可独立研究界面。计算核心是单独的依赖，已发布包与公开源码的对应关系需补证。[Worker][web-worker] · [依赖锁][web-lock] |
| 集成复杂度 | 高。涉及 Go 工具链、嵌入路由、跨语言接口及场景和分析结果映射，范围大于 Phase 0 | 静态原型概念易映射，完整集成涉及多机制状态和采集入口隔离，许可证阻止纳入当前项目 | 中。借鉴面板和 Worker 消息成本低，引入整套 UI 涉及 Node 构建、WASM、配置转换及跨平台 WebView 验证 |
| 已知限制与验证缺口 | 训练、受控终端、虚拟文件系统不在审查到的模拟范围。精度取决于场景与数据，估算结果不代表实机。目录资产和依赖许可需分别核验。[README][blis-readme] · [第三方许可][blis-notice] | Alpha、许可证待定。分析与实机证据受适用范围限制。上游列出的软硬件组合测试不能证明实机准确性。[README][ml-readme] | README 示例与锁文件中的包名和版本不一致。npm 0.2.1 的 `gitHead` 为 `bf065e371c1d012634e5af8b624a710979c9daf4`，GitHub 按此 ref 读取返回 404。核心测试只对应已读公开提交。[README][web-readme] · [依赖锁][web-lock] · [npm 元数据][web-npm] |
| 可验证证据 | 读取 [README][blis-readme]、[许可][blis-license]、[事件队列][blis-queue]、[驱动测试][blis-test]及 [KV 配置往返测试][blis-kv-test] | 读取 [README][ml-readme]、[事件驱动][ml-event]、[内存源码][ml-memory]和 [内存测试][ml-memory-test]、[PP／缓存／swap 集成测试][ml-mixed] | 读取 [README][web-readme]、[许可][web-license]、[界面][web-app]与 [Worker][web-worker]。公开 Rust 核心按 [65acf5b9f65a56b85072fff3adb89531687b0e1e][core-pin] 阅读 [许可][core-license]、[事件堆][core-engine]、[WASM 接口][core-wasm]与 [随附配置回归测试][core-test]。 |
| 推荐复用方式 | **Algorithm Reference**。借鉴同刻事件排序、模拟工作负载和成本模型的分界。待需要服务级仿真时再评估 Adapter Integration。 | **Rejected**（依赖及源码）。可独立检验公开描述的 KV 容量和截止边界案例。 | **UI Reference**。借鉴后台任务进度、配置面板和可视结果。后续采用可单步的项目内核，进度快照与模拟事件分别建模。 |

三者的首要目标都是服务仿真或结果展示。当前原型首先需要可解释的硬件与模型容量估算，以及由受控 Shell、配置文件和单步事件共享的状态。BLIS 的事件排序与 Inference Lab Web 的界面交互可以分别提供参考，Phase 0 无需引入整套模拟器。

[blis]: https://github.com/inference-sim/inference-sim
[blis-pin]: https://github.com/inference-sim/inference-sim/tree/ba28645b4782be5186ab192bff5fdea159001294
[blis-license]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/LICENSE
[blis-notice]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/substrate/catalog/NOTICE
[blis-ci]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/.github/workflows/ci.yml
[blis-readme]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/README.md
[blis-driver]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/sim/engine_driver.go
[blis-scenario]: https://github.com/inference-sim/inference-sim/tree/ba28645b4782be5186ab192bff5fdea159001294/examplescenarios
[blis-kv]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/cmd/kv_offload.go
[blis-queue]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/sim/event_queue.go
[blis-test]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/sim/engine_driver_test.go
[blis-kv-test]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/cmd/kv_offload_device_test.go
[blis-mod]: https://github.com/inference-sim/inference-sim/blob/ba28645b4782be5186ab192bff5fdea159001294/go.mod
[ml]: https://github.com/eyuansu62/mlsys-simulator
[ml-pin]: https://github.com/eyuansu62/mlsys-simulator/tree/557a77598b679d73769b4b3fdbe6994cf6642ebd
[ml-project]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/pyproject.toml
[ml-ci]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/.github/workflows/ci.yml
[ml-readme]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/README.md
[ml-memory]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/mlsys_sim/memory.py
[ml-event]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/mlsys_sim/event_driver.py
[ml-config]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/mlsys_sim/config.py
[ml-cli]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/mlsys_sim/cli.py
[ml-test]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/tests/test_event_driver.py
[ml-memory-test]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/tests/test_memory.py
[ml-mixed]: https://github.com/eyuansu62/mlsys-simulator/blob/557a77598b679d73769b4b3fdbe6994cf6642ebd/tests/test_mixed_integration.py
[web]: https://github.com/doublewordai/inference-lab-web
[web-pin]: https://github.com/doublewordai/inference-lab-web/tree/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3
[web-license]: https://github.com/doublewordai/inference-lab-web/blob/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3/LICENSE
[web-readme]: https://github.com/doublewordai/inference-lab-web/blob/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3/README.md
[web-project]: https://github.com/doublewordai/inference-lab-web/blob/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3/package.json
[web-lock]: https://github.com/doublewordai/inference-lab-web/blob/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3/package-lock.json#L327-L332
[web-worker]: https://github.com/doublewordai/inference-lab-web/blob/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3/src/simulator.worker.ts
[web-app]: https://github.com/doublewordai/inference-lab-web/blob/e8d71f6aa548f7729db8c139afb4a2d2c7e70ef3/src/App.tsx
[web-npm]: https://registry.npmjs.org/@doublewordai%2finference-lab/0.2.1
[core-pin]: https://github.com/doublewordai/inference-lab/tree/65acf5b9f65a56b85072fff3adb89531687b0e1e
[core-license]: https://github.com/doublewordai/inference-lab/blob/65acf5b9f65a56b85072fff3adb89531687b0e1e/LICENSE
[core-readme]: https://github.com/doublewordai/inference-lab/blob/65acf5b9f65a56b85072fff3adb89531687b0e1e/README.md
[core-engine]: https://github.com/doublewordai/inference-lab/blob/65acf5b9f65a56b85072fff3adb89531687b0e1e/src/simulation/engine.rs
[core-wasm]: https://github.com/doublewordai/inference-lab/blob/65acf5b9f65a56b85072fff3adb89531687b0e1e/src/wasm.rs
[core-test]: https://github.com/doublewordai/inference-lab/blob/65acf5b9f65a56b85072fff3adb89531687b0e1e/tests/shipped_configs_run.rs
