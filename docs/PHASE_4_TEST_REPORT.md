# Phase 4 acceptance checkpoint

## Baseline — 8afa294

PR #4 merged to main; its merge tree equals the Phase 3 branch tree. Both GitHub Actions jobs for the main merge passed. In the isolated Windows checkout, all five required pre-change npm commands exited 0: check (82 tests, 0 failures/skips), example, example:phase3, desktop:build, desktop:smoke. The real desktop smoke preserved Phase 3 evidence; Chromium logged cache warnings without failing. The owner's Chinese goal remains untouched in the previous worktree.

## Compatibility matrix before implementation

| Input | Read and reproduce | Preserve |
|---|---|---|
| Project v1 | Stopped A, historical FP16 configuration | No write-back, synthetic B or added trace |
| Experiment v2 | Stopped A/B and freeze, historical resource rule and optional v1 trace | No allocation restoration or rule upgrade |
| Experiment v3 | Scene-scoped resource rule and teaching data; replay each trace by its own rule | Historical A without resourceProfile stays historical; preserve original |
| Experiment plan v1 | Bind only to the loaded outer schema and requested scene, validate and preview | No paths, project opening, automatic run or edit |
| Experiment report v1 | Read-only exported evidence, independent version | Never an executable input or a project |

Sweep points will use isolated Workspace dispatch through the formal positive queue and ledger, retaining external reservations. Current A/B, revisions and traces stay unchanged. Existing project and trace schemas do not change.

## Findings on unchanged baseline

- R1: at context 4096, an outside owner reservation of 23 B named sim-weight-0 caused a ready calculation but a CONFLICT during RUN_SIMULATION. The original ledger and revision remained unchanged.
- R2: MHA with one layer/head/dimension/parameter and context 1,000,000,001 produces a valid no-trace roundtrip; the 22,089-byte trace-inclusive output was accepted on save, then rejected as Invalid trace number.


## Evidence map

R1/R2 regression tests: tests/phase4-boundaries.test.ts; legacy serialization, replay, both pool checks and fault behavior are retained. Phase 2 E01–E12 and Phase 3 P3-01–P3-12 remain in the existing test/fixture/real-window suite and their commands are executed with Phase 4. Phase 4 P4-01–12 map to tests and manual operations in PHASE_4_EXPERIMENTS.md. The 14 reference rows are cross-checked through independent Workspace positive runs and integer hand calculations, not by asking inverse capacity to produce the expected values.

Windows runtime evidence uses a real Electron window, real React state, main/preload IPC, original Lab queue and actual file reads/writes. Native selection and confirmation only are substituted. The separate desktop:smoke:restart process opens the original fixture and saved plan and verifies equality to the first process's JSON report. The 125% test changes Electron zoom and content size and checks table scrolling and no horizontal page overflow. It is not a hardware DPI or full OS permission audit. Phase 4 screenshots use p4-* names; SHA-256 screenshot uniqueness is checked in the desktop smoke. Sandbox, blocked renderer fetch/window open, safe file type/size, export failure and redaction are covered; no real ML service is launched. Full adversarial filesystem races or system-wide network monitoring are not claimed.

Final commands: npm run check; npm run example; npm run example:phase3; npm run example:phase4; npm run desktop:build; npm run desktop:smoke; npm run desktop:smoke:restart. The GitHub workflow also installs locked dependencies and the verified Electron distribution on Windows. Ubuntu runs core checks and all offline examples. The final PR SHA, both job results and artifact link are reported with the actual CI run.

## 本地实跑结果

Windows NT 10.0.26200.0 x64，Node v24.16.0，npm 11.13.0，Electron 45.7.0。修改前 82/82（0 失败、0 跳过）；Phase 4 全量 92/92（0 失败、0 跳过）。三套离线示例、构建、真实 Windows 桌面 smoke 及独立进程复绑 smoke 均退出 0。Electron 的缓存目录警告不影响退出状态；预期的错误文件与拒绝写入在日志中可见。

| 证据文件 | 内容 |
|---|---|
| p4-plan-preview.png | 已绑定 B 计划和预览，还未运行 |
| p4-result-table.png | 8192 / 8472 / 8473 与结果表 |
| p4-8472-memory-only.png | 余 12,288 B、仅内存通过 |
| p4-8473-deficit.png | 缺 57,344 B、实际提交为 0 |
| p4-confirm-apply.png | 只更改上下文的确认和来源 |
| p4-stale-refused.png | 切换场景后确认被拒绝 |
| p4-report-preview.png | Simulation 只读报告 |
| p4-cancelled.png | 保留两点，其余未运行 |
| p4-narrow-125.png | 1040×760 DIP 窗口设置与 125% 缩放下可滚动 |
| p4-restart-rebind.png | 新 Electron 进程重开参考项目并复跑同一份已保存计划 |

