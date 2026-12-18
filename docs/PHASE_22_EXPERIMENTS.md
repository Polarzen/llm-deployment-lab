# Phase 22 实验手册

1. Windows 桌面打开参考实验；登记 SGLang，选择合成 MoE MLA 4B，C = 8192、P = 2。应用部署；正式 S 可为 0 或 384。
2. 打开请求调度，选择预填充预算和前缀复用对照；载入重复文档，确认 T = 4、实验 S = 4，比较。
3. t = 1 缓存未发布；t = 2 选择 A 查看发布；t = 3 和 4 活动为零，复用侧保留 147,456 B；t = 5 选 B，定位到 A 的发布，再返回 B。展开 KV 明细区，比较进入、写入后及释放。t = 7 缓存清空，左侧继续到 10。
4. 同一配置通过虚拟显存压力使预算恰为 8,000,442,368 B，再减少 1 B；观察 C 在第 5 步等待，第 7 步首次准入并命中。
5. 切换 vLLM，T = 8，两个到达步为 0、5 的 I = 18、O = 2 请求。S = 15/16/17 的 B 命中应为 0/16/16。对照 T = 8 的两个 I = 6 短请求，检验省工作但不省步。
6. 生产入口在命中后原生另存，再完整退出，以新进程打开同一文件。首次展开面板应为批次、整段对分块默认状态、T = 4、正式 S、时钟 0 和空草稿；重新运行仍从冷缓存开始。

独立数值推导、迟到拒绝和长样本见 [GOAL 第 7 节](roadmap/PHASE_22_GOAL.zh-CN.md)。执行 `npm run example:phase22`、`npm run desktop:smoke:scheduling`、`npm run desktop:smoke:scheduling-restart` 和 `npm run desktop:smoke:scheduling-production`。截图及业务 JSON 写在 `dist/desktop-smoke/`，不提交生成物。
