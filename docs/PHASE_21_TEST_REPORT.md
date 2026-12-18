# Phase 21 测试记录

## 复核边界

Phase 20 的已验证基线树为 `5e34ad59c10162f6fc5390ac0d3b76cf2973086f`（main `68d369b`）。在相同树上复现 v4 对乱序服务就绪及缺失故障应用的漏检，定向测试先失败再通过。该提交合并后的 Windows CI 在 Phase 11 暂存敏感性脚本等待微调第 7 行时失败；相同基线在本地真实 Windows Electron 的正常/独立进程通过，不能据此认定 CI 原因。最终候选保留第 7 行的原断言，并在失败时保存实际状态及截图。

## 复核入口

- `npm run check`：类型、代码检查和领域测试；手算基准另由 `npm run example:phase21` 执行。
- 19 个示例以及已有 29 个历史桌面入口保留；命令顺序见 [GOAL 第 13 节](roadmap/PHASE_21_GOAL.zh-CN.md)。
- Windows 调度两轮分别输出业务 JSON、环境 JSON 与 PNG；重启轮要求业务完全相同。生产入口用原生对话框将处于 t = 2 的临时实验中的正式工作区另存为新文件，退出后用不同 PID 打开同一文件并复算。
- 最终头提交的公共 CI、Windows 完整回归与调度证据以 GitHub Actions 的终态和归档为准；本地通过不能替代。逐项入口见 [实验索引](PHASE_21_EXPERIMENTS.md)。
