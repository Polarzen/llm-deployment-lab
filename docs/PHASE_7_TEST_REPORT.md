# Phase 7 测试记录 · Sampling Lab（合并时的历史记录）

基线：main 0084937249ed2cdcc3d2d10fa61dd96a19a7c68f（树 690252aa7df8cd2cc6eddc7754fbf7dec644d317），Phase 6 合并后 [CI 49442435478](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49442435478) 两平台成功。本地基线使用 Node 24.16.0、Electron 45.7.0、锁文件，不更改系统权限。

Windows 核心 npm.cmd run check：121 个测试，通过 121、失败 0、跳过 0；保留 Phase 6 的 114 个基线用例。独立分数/熵参考、BigInt 整数流和 CDF 断点写于 tests/sampling.test.ts，不从生产结果抄出期望。当前离线示例入口为 example、example:phase3、example:phase4、example:phase5 和 example:phase7。采样示例使用同一产品模块，不包括真实模型文件或网络。现有 tsc 只覆盖 src、examples、tests；桌面 TSX 由 esbuild 构建和实际 Electron 验证，不等同于独立 TSX 类型检查。

Windows 新窗口通过真实 Electron WebContents 操作键盘、数字控件、图形、播放、查看、返回；未替换采样器或调用模拟部署替代采样。窗测使用隔离离线模式。工作区回归只替代测试所需的系统文件对话框；比对 A/B 及历史轨迹保存字节。新增重启独立运行 A、D、E，比较两份 JSON 字节。缩放使用真实窗口 1040×760 DIP 和 125% WebContents 应用缩放；不声称覆盖所有屏幕 DPI、读屏器或 Linux GUI。

CI 分别运行 Windows 与 Ubuntu 核心和全离线例；Windows 额外运行构建、旧冒烟与采样两次独立进程。截图和两份 JSON 由 windows-desktop-evidence 收存。结果以独立 PR 最新 SHA 的实际终态为准。Electron 本地可能输出磁盘/GPU 缓存日志；以断言、退出码、制品为验收依据，不调整宿主权限。
