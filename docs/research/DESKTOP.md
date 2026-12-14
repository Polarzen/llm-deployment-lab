# 桌面容器与图表组件源码调研

审查日期为 2026-12-14（Asia/Hong_Kong）。三个官方公开仓库均可访问。通过 GitHub API 核对仓库元数据、默认分支提交、完整递归树和指定文件内容。递归树均未截断。维护状态根据归档标记和默认分支提交日期判断。结论基于静态阅读，Windows 11 x64 打包、启动、无独立 GPU 运行和性能尚未实测。

## 候选项目对比矩阵

| 候选 | 官方地址、可访问性、维护状态 | 固定提交 | 技术栈 | 是否需要 GPU / 权重 | 单机部署 | CPU/GPU 混合分配 | 事件驱动模拟 | CLI / 配置文件 | 核心独立复用 | 集成复杂度、局限 | 许可证兼容性 | 推荐复用方式 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tauri | [tauri-apps/tauri][t-repo] 可访问、未归档，`dev` 提交于 2026-12-13 UTC | `f5702eddfb05dd99207091e3e2ff562f322f93d7` | Rust、TypeScript、Tao/WRY、Windows WebView2 | 无推理 GPU 或模型权重依赖，渲染由系统 WebView 提供 | 支持本机桌面应用，应用可将业务操作限定在本地 | 无，模拟内核负责 | 无，框架事件和 IPC 可承载请求与更新 | `tauri dev/build`，有 `tauri.conf.json`，JSON5 和 TOML 受编译特性控制 | 可用框架包与 API，WebView 和窗口依赖原生运行时，无独立模拟模块 | 中，Windows 原生构建、WebView2 分发及跨语言 IPC；接入独立核心时另需包入和验证进程边界 | MIT 或 Apache-2.0 双许可，推荐按 Apache-2.0 使用并留存适用声明，另查发行物依赖 | **Direct Dependency**，安装体积约束下的备选容器 |
| Electron | [electron/electron][e-repo] 可访问、未归档，`main` 提交于 2026-12-14 UTC | `ef0697109f759a152baff3811df4e5975d733513` | Chromium、Node.js、C++、TypeScript | 无推理 GPU 或模型权重依赖，提供关闭硬件加速的 API | 支持本机桌面应用，发行物携带运行时 | 无，模拟内核负责 | 无，IPC 可承载请求与更新 | 有 `electron` 启动器和应用 `package.json`，另有运行时参数 | 可用 Electron 包和 API，主进程与渲染进程 API 依赖其运行时，无独立模拟模块 | 中，适合 TypeScript 内核直接接入主进程，需维护 preload、IPC 校验和 Chromium/Node 更新；发行物内含运行时 | MIT 与项目 Apache-2.0 可兼容，保留 MIT 版权与许可文本，另查随包 Chromium 等第三方声明 | **Direct Dependency**，后续优先验证的桌面容器 |
| Apache ECharts | [apache/echarts][c-repo] 可访问、未归档，`master` 提交于 2026-12-10 UTC | `0be78660a549db06a1539282430509ba92ab8dfe` | TypeScript 源码、JavaScript 包、zrender、Canvas/SVG | 无推理 GPU 或模型权重依赖，有 SVG 渲染入口 | 可在单机本地页面嵌入，需前端宿主 | 无 | 无，有图表 action 和时间线视图 | 无产品 CLI，有开发脚本，图表经 `setOption` 接收对象，无产品配置文件约定 | 图表和渲染器可按需注册，依赖 ECharts 核心和 zrender | 低至中，图表需由记录投影生成，Graph 的拖拽示例只覆盖图表操作，工作区连接编辑、状态和持久化需应用实现 | Apache-2.0，保留适用的 LICENSE、NOTICE 和所用发行物的第三方声明 | **Direct Dependency**，后续用于资源图表与事件回放视图 |

## Tauri 源码证据

- README 和构建清单确认 Rust 桌面端、基于系统 WebView 的前端和双许可。运行时代码包含 WebView2 缺失时的错误路径，安装说明和部署验证需覆盖 WebView2 可用性。[README][t-readme]、[Cargo.toml][t-cargo]、[WebView2 运行时代码][t-wry]、[Apache-2.0][t-apache]、[MIT][t-mit]
- CLI 定义开发启动和应用构建，构建入口读取前端产物配置并生成发行包。配置解析代码列出默认的 JSON 以及受特性控制的 JSON5 和 TOML。这些文件归框架管理，模拟实验配置由项目自己的数据模型管理。[CLI 入口][t-cli]、[构建][t-build]、[配置解析][t-config]
- 前端 `invoke` 调用 Rust 处理器。能力定义声明窗口、WebView 和权限范围，运行时按照调用来源匹配。WebView 分发路径对本地自定义命令的 ACL 强制条件取决于应用是否声明 ACL。后续接入时应显式声明应用 IPC 权限，只注册经校验的模拟操作，发布包中不暴露进程启动能力。[前端 IPC][t-invoke]、[能力定义][t-cap]、[授权分支][t-auth]、[WebView 分发][t-dispatch]
- 源码内同一授权模块包含远程来源被拒绝、拒绝规则优先和作用域匹配测试。测试工具可用 MockRuntime 读取 IPC 响应，独立测试文件覆盖应用重启。此次仅审阅源码。[ACL 测试][t-auth-test]、[MockRuntime 工具][t-mock]、[重启测试][t-test]

## Electron 源码证据

- README 确认 Windows x64 预构建发行物及 Chromium/Node.js 技术栈，npm 清单提供 Electron 启动器。进程文档说明应用的 `package.json` 主入口、主进程、渲染进程及 preload。原生 BrowserWindow 源码创建并关联窗口和 WebContents，App API 文档提供关闭硬件加速的入口。[README][e-readme]、[npm 清单][e-npm]、[进程模型][e-model]、[BrowserWindow][e-window]、[硬件加速设置][e-gpu]
- 渲染进程的 invoke 和主进程的 handler 构成往返 IPC。官方安全文档要求校验 sender 并限制暴露的 IPC 接口。后续对照方案应使用本地页面、沙箱和上下文隔离，通过 preload 暴露固定操作并在主进程校验来源与参数。[渲染端 IPC][e-renderer]、[主进程 IPC][e-main]、[安全文档][e-security]
- IPC 测试覆盖同步、异步响应、错误传输与未注册 handler。窗口测试文件覆盖窗口行为。本次审查确认仓库的 MIT 文本，未封存预构建包，分发时需以所选版本实际发行物复核第三方许可清单。[IPC 测试][e-test]、[窗口测试][e-window-test]、[MIT][e-license]

## Apache ECharts 源码证据

- ECharts 图表核心接受 `setOption` 和 `dispatchAction`。Canvas 或 SVG 渲染器可分别注册。图表组件应读取模拟核心的事件记录和快照，由应用将前端操作映射到统一状态入口，模拟时钟和运行控制仍归模拟核心。[README][c-readme]、[包清单][c-pkg]、[核心源码][c-core]、[Canvas][c-canvas]、[SVG][c-svg]
- 内置 timeline action 更新图表索引、切换播放状态及重新载入相应图表选项。Graph 视图按节点配置注册拖拽。手动测试页覆盖 timeline 播放事件及 Graph 各布局的拖拽差异，图形单测验证 `setOption` 更新和删除行为。[时间线][c-time]、[Graph 视图][c-graph]、[时间线测试页][c-time-test]、[拖拽测试页][c-graph-test]、[图形单测][c-unit]
- LICENSE、NOTICE 和安装包记录需随复用版本核对。审查提交的包清单将 zrender 指向上游 `master`，因此后续选用稳定发布包并通过锁文件固定实际传递依赖，避免直接依赖开发分支。[LICENSE][c-license]、[NOTICE][c-notice]、[包清单][c-pkg]

Phase 0 保持独立标准库原型，本表三项均为后续候选。按 [ADR-001](../adr/ADR-001-TECH_STACK.md) 先验证 Electron 隔离、打包及前端向同一模拟状态提交动作。若体积或资源成本影响交付，再用 Tauri 做同等功能对照，实测安装包大小、空闲内存及无独立 GPU 启动。ECharts 可在事件查询与回放数据合同稳定后接入。

[t-repo]: https://github.com/tauri-apps/tauri
[t-readme]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/README.md
[t-cargo]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/Cargo.toml#L44
[t-apache]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/LICENSE-APACHE-2.0
[t-mit]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/LICENSE-MIT
[t-wry]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri-runtime-wry/src/lib.rs#L4461
[t-cli]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri-cli/src/lib.rs#L147
[t-build]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri-cli/src/build.rs
[t-config]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri-utils/src/config/parse.rs#L32
[t-invoke]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/packages/api/src/core.ts
[t-cap]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri-utils/src/acl/capability.rs
[t-auth]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri/src/ipc/authority.rs#L462
[t-dispatch]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri/src/webview/mod.rs#L2203
[t-auth-test]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri/src/ipc/authority.rs#L997
[t-mock]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri/src/test/mod.rs#L298
[t-test]: https://github.com/tauri-apps/tauri/blob/f5702eddfb05dd99207091e3e2ff562f322f93d7/crates/tauri/tests/restart.rs
[e-repo]: https://github.com/electron/electron
[e-readme]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/README.md
[e-license]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/LICENSE
[e-npm]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/npm/package.json
[e-model]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/docs/tutorial/process-model.md
[e-gpu]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/docs/api/app.md#L2099
[e-security]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/docs/tutorial/security.md
[e-renderer]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/lib/renderer/api/ipc-renderer.ts
[e-main]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/lib/browser/api/ipc-main.ts
[e-window]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/shell/browser/api/electron_api_browser_window.cc
[e-test]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/spec/api-ipc.spec.ts
[e-window-test]: https://github.com/electron/electron/blob/ef0697109f759a152baff3811df4e5975d733513/spec/api-browser-window.spec.ts
[c-repo]: https://github.com/apache/echarts
[c-readme]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/README.md
[c-license]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/LICENSE
[c-notice]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/NOTICE
[c-pkg]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/package.json
[c-core]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/src/core/echarts.ts
[c-canvas]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/src/renderer/installCanvasRenderer.ts
[c-svg]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/src/renderer/installSVGRenderer.ts
[c-time]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/src/component/timeline/timelineAction.ts
[c-graph]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/src/chart/graph/GraphView.ts
[c-time-test]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/test/timeline-event.html
[c-graph-test]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/test/graph-draggable.html
[c-unit]: https://github.com/apache/echarts/blob/0be78660a549db06a1539282430509ba92ab8dfe/test/ut/spec/component/graphic/setOption.test.ts
