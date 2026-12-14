# 候选比较与复用决策

点击首列进入各项的完整分表，包含可访问性、维护、SHA、源码与测试位置、运行前提、混合分配、事件、命令、配置、集成成本和许可。下表为采用建议。Phase 0 所有计算与交互均为独立实现。

|候选|代码许可|建议方式|取舍|
|---|---|---|---|
|[SimuMax](SIMULATORS_A.md)|Apache-2.0|Algorithm Reference|参考分项内存轨迹，训练图范围过大|
|[Vidur](SIMULATORS_A.md)|MIT|Algorithm Reference|事件生命周期，避免剖析预测器依赖|
|[Opal](SIMULATORS_A.md)|Apache-2.0|Algorithm Reference|分层缓存，不接自动读取远端配置的路径|
|[inference-sim](SIMULATORS_B.md)|Apache-2.0|Algorithm Reference|服务级同刻排序，当前无需 Go 运行边界|
|[mlsys-simulator](SIMULATORS_B.md)|未授权|Rejected|排除依赖和源码|
|[inference-lab-web](SIMULATORS_B.md)|前端 MIT|UI Reference|进度和面板，WASM 来源仍待补证|
|[llmfit](HARDWARE.md)|MIT|Algorithm Reference|异构资源诊断，不接硬件探测或 provider|
|[ModelFit](HARDWARE.md)|Apache-2.0|Algorithm Reference|输入检查与解释，暂不引入策略栈|
|[llm-capacity-planner](HARDWARE.md)|MIT|Algorithm Reference|分项容量，排除远端文件探测|
|[llama.cpp](ENGINES.md)|MIT|Algorithm Reference|三参数子集，未复制分配器|
|[Ollama](ENGINES.md)|MIT|Algorithm Reference|后续 Modelfile 语义，排除下载逻辑|
|[vLLM](ENGINES.md)|Apache-2.0|Algorithm Reference|请求与 KV 规则，排除运行时|
|[SGLang](ENGINES.md)|Apache-2.0|Algorithm Reference|前缀缓存和调度，暂不建模|
|[React Flow](INTERFACE.md)|MIT|Direct Dependency|Phase 1 节点编辑|
|[Cytoscape.js](INTERFACE.md)|MIT|UI Reference|图分析备选，避免双画布|
|[xterm.js](INTERFACE.md)|MIT|Adapter Integration|受限输入适配，不连接 PTY|
|[Tauri](DESKTOP.md)|MIT 或 Apache-2.0|Direct Dependency|体积有约束时再评估，暂缓|
|[Electron](DESKTOP.md)|MIT|Direct Dependency|Phase 1 先验证隔离和 Windows 打包|
|[ECharts](DESKTOP.md)|Apache-2.0|Direct Dependency|数据稳定后再评估时间线|

Direct Dependency 表示按包导入，Adapter Integration 表示通过受控接口隔离，Source Reuse 表示复制或修改源码（本次无），Algorithm Reference 与 UI Reference 只参考规则或交互，Rejected 排除引入。

Apache-2.0 项目可按各自条件组合以上 MIT 和 Apache-2.0 代码，不能抹去上游许可。[再分发要求](https://www.apache.org/licenses/LICENSE-2.0)与[保留声明规则](../../THIRD_PARTY.md)同样适用于后续复制。双许可组件可选择 Apache-2.0。仅有仓库可见性不构成授权。模型目录、数据、字体、浏览器二进制、WASM 和传递依赖必须按实际发行物逐项复核。
