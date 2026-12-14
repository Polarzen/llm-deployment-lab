# ADR-001 · 以 TypeScript 贯通仿真和交互

2026-12-14 采纳 C。当前以 Node 24 的 CLI 交付。目标桌面端用 React、React Flow、xterm.js 和 Electron，待 Phase 1 单独验证安装、离线运行和隔离。没有为界面预装依赖。

## 比较

以下是面向单人维护、单机单卡、按事件计算的设计判断。体积和性能均未做桌面实测。

|决策因素|A · React + Tauri + Rust 核心|B · React + Python 核心 + Tauri|C · React + Electron + TS 核心|
|---|---|---|---|
|Windows 开发与打包|Rust、MSVC、WebView2、前端工具链|同 A 的容器另带 Python 与 sidecar 打包|Node 工具链，桌面需分发 Electron、签名及更新|
|代码复用|可评估 llmfit 子模块，需切断探测和下载|Python 调研项目较多，仍要剥离框架、模型和标定依赖|图和终端可直接接入，资源规则自主实现|
|CPU-only|支持|纯 Python 支持，排除依赖 GPU 的执行路径|支持，CLI 已验证|
|内存|原生核心加系统 WebView|多一个解释器及进程|桌面含 Chromium，CLI 只用 Node|
|安装体积|可借用系统 WebView|额外嵌入解释器与包|预期较大，绑定浏览器和 Node|
|计算|适合后续大规模队列，当前无此需求|可用整数原型，跨进程有序列化开销|六步队列和整数运算足够，长任务需考虑 Worker|
|GUI 与 Shell|跨 Rust 边界定义消息|需维护进程协议、异常退出与版本|同一实例的类型化调用，跨特权边界仍需运行时校验|
|自动测试|Cargo + 前端测试 + 桥接|Python + 前端 + IPC 契约|node:test 直测领域、Shell 及组合流程|
|隔离|能力清单约束原生指令|应选受控 stdio，HTTP 另有鉴权风险|无 HTTP/PTY，桌面须隔离 renderer、限制 preload|
|跨平台|不同系统 WebView 有差异|还需按平台制作解释器包|Chromium 渲染统一，仍需按 OS 构建|
|长期成本|双语言和桥接|多个运行时、协议和分发链|单语言，代价是及时更新 Electron 和审核 npm 依赖|

## 决策证据与复审

本机已有 Node 24.16.0、Python 和 VS C++，未找到 Cargo 或 rustc。[Tauri Windows 前提](https://v2.tauri.app/start/prerequisites/)会引入额外安装。[Node 的类型擦除](https://nodejs.org/docs/latest-v24.x/api/typescript.html)允许直接运行本项目的可擦除语法，类型检查独立使用 tsc。原型通过 [集成用例](../../tests/integration.test.ts) 验证了同一对象接受两种入口、按字节给出不同终态，不需要第二种语言。[候选矩阵](../research/CANDIDATE_COMPARISON.md) 未发现必须为之嵌入另一个运行时的模块。

若桌面资源预算无法满足，再比较 Tauri 仅作壳。若事件量造成实测阻塞，先隔离计算线程，再基于负载评估原生核心。遵循 [Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security)，容器接入有独立验收门槛。
