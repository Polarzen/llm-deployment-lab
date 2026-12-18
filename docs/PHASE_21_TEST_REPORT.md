# Phase 21 测试记录

## 复核边界

Phase 20 的已验证基线树为 `5e34ad59c10162f6fc5390ac0d3b76cf2973086f`（main `68d369b`）。在相同树上复现 v4 对乱序服务就绪及缺失故障应用的漏检，定向测试先失败再通过。该提交合并后的 Windows CI 在 Phase 11 暂存敏感性脚本等待微调第 7 行时失败；相同基线在本地真实 Windows Electron 的正常/独立进程通过，不能据此认定 CI 原因。最终候选保留第 7 行的原断言，并在失败时保存实际状态及截图。

## 复核入口

- `npm run check`：类型、代码检查和领域测试；手算基准另由 `npm run example:phase21` 执行。
- 19 个示例以及已有 29 个历史桌面入口保留；命令顺序见 [GOAL 第 13 节](roadmap/PHASE_21_GOAL.zh-CN.md)。
- Windows 调度两轮分别输出业务 JSON、环境 JSON 与 PNG；重启轮要求业务完全相同。生产入口用原生对话框将处于 t = 2 的临时实验中的正式工作区另存为新文件，退出后用不同 PID 打开同一文件并复算。
- 最终头提交的公共 CI、Windows 完整回归与调度证据以 GitHub Actions 的终态和归档为准；本地通过不能替代。逐项入口见 [实验索引](PHASE_21_EXPERIMENTS.md)。

## 本地实测记录

- Linux 和真实 Windows 的 `npm run check`：265 项通过，0 失败、0 跳过。Linux 共 19 个离线示例通过；Electron 构建通过。
- Windows 调度 PID 34408 和 34076：三种窗口设置通过，窄窗页面缩放 125% 的 CSS 视口 821 × 558。两份业务 JSON 各 1,947 B，SHA-256 同为 `2a236a3afa6c31cf0eb1fd20ec8ef0f28ce3e8a82a65ac574588d94cd4356ecb`。分别检查设备绑定草稿、组合端点、两种页状态、确切预算及减 1 B、32 行长区间。
- 原生程序 PID 8092 保存处于 t = 2 的 T=5、S=1 三行实验时的正式工程，文件 4,847 B，schema 6；PID 18256 原生打开同一文件。正式状态与无临时实验的保存内容一致；三个临时请求未恢复；复算两份观察结果均为 16 槽预留、11 槽写入。
- Windows 基线敏感性检查在修改前的两个进程及本地候选的两个进程均通过，未复现历史 Windows CI 的第 7 行超时；候选保留了失败诊断。
- 本地截图索引：`p21-coverage-2.png`（窄窗，C 释放）；`p21-page-16-to-17.png`（vLLM 跨页）；`p21-endpoint-2.png`（C 的首尾同时）；`p21-production-same-file-reopened.png`（生产入口重启后复算）。
