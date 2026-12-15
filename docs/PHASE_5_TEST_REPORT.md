# Phase 5 测试与证据 · Simulation

- 基线：499722461a67cfa23d4091a85cdf8678353b7b5e，和已验收 Phase 4 最终头 0a23677378fb73082adf365baca09152b2bad89e 的树一致。合并后 [CI 49432335801](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49432335801) 的 Windows / Ubuntu 两项通过。Windows 基线重跑包括 92 项测试、三例、打包、真实窗口和独立进程。
- 本轮 Windows Node 24.16.0 / Electron 45.7.0：npm run check 实际 103 项通过，0 失败、0 跳过；离线用 example、example:phase3、example:phase4、example:phase5。新增测试从 Phase 4 冻结字节、可复算参考报告与单字段变异开始，保留旧测试与原断言。正例核对手算的跨规则差额 503,316,480 B、0/−1 B、模型上限余量 6,898,167,808 B。
- Windows Docker/VM 未用于代替实机。Windows Electron 通过真实 renderer、preload、IPC、受控本地文件与另存路径。测试只替换系统对话框选择、用于可重复的测试文件与启动参数；应用本身的处理保持真实。验证运行期离线、双侧顺序、三题、取消后的报告、失败保留、JSON 与 Markdown、输入路径保护和独立进程重启。
- 截图随 GitHub Actions Windows 的 windows-desktop-evidence 上传：p5-8472、p5-preview、p5-invalid-replacement、p5-partial、p5-sparse、p5-model-limit、p5-narrow、p5-restart。窄窗 1040 × 760 DIP、125% 验证表格能滚到终点且页面不额外横向溢出。Ubuntu 验证核心和离线示例，不主张 Linux GUI 兼容。
- 以关联 PR 最新头的 Checks 为远端最终证据。可观察到 Electron 在测试环境输出缓存日志；验收依据进程退出状态、DOM、输出文件和截图。代码审查、CI、实机验收是分开的证据，不是完整安全认证。
