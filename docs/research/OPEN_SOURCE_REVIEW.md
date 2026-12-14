# 开源源码审查 · 2026-12-14

19 个官方仓库均能读取。逐项核对默认分支提交、文件树、README、许可正文或缺失情况、关键实现与可找到的测试。仅取公开文本，临时调研材料与主仓库隔离。没有整仓引入、执行外部程序或运行上游测试。表中可用性和维护状态仅对应固定快照。未看到测试的项目记录了检索范围与替代证据。

|问题|固定提交、文件与证据|对原型的影响|
|---|---|---|
|怎样调度、分配、观察内存|[SimuMax、Vidur、Opal](SIMULATORS_A.md)|保留离散步骤、账本和输入解释。没有校准就不预测延迟|
|如何处理同刻事件及长任务|[inference-sim、mlsys-simulator、inference-lab-web](SIMULATORS_B.md)|单机串行先用 FIFO。未授权代码排除，前端进度与模拟时间分离|
|如何比较硬件规格和模型需求|[llmfit、ModelFit、Capacity Planner](HARDWARE.md)|显存和内存分开记账。容量显式输入，排除联网路径|
|哪些参数可以可靠模拟|[llama.cpp、Ollama、vLLM、SGLang](ENGINES.md)|仅解析 llama-server 三个短参数，参数映射受版本约束|
|如何编辑拓扑并隔离终端|[React Flow、Cytoscape.js、xterm.js](INTERFACE.md)|未来画布编辑走受控动作，终端只发送文本|
|桌面分发和可视化|[Tauri、Electron、ECharts](DESKTOP.md)|先验证单语言集成，推迟图表库|

## 证据边界

Vidur 没有在所查树中找到单元套件，SimuMax 的测量脚本不能视作离线推理用例。mlsys-simulator 没有明确的代码复用许可。inference-lab-web 锁定的 WASM 包与公开源码的对应提交无法独立确认。以上限制不影响自有规则和本地测试，禁止把相关上游行为写成已验证的本项目能力。

[矩阵](CANDIDATE_COMPARISON.md) 是选型结论，[ADR-001](../adr/ADR-001-TECH_STACK.md) 记录技术栈取舍，[第三方清单](../../THIRD_PARTY.md) 记录实际依赖。
