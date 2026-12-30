# Phase 40 · TP+PP+EP 混合推理交付报告

**受测提交 `0e41e82` 验收通过，30/30。** P40-01 至 P40-28 本地自动检查通过。P40-29 两项人工验收通过。P40-30 受测头 [CI #235](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802) 及两份工件已核验。归档头的三项检查与工件单独登记在[草稿 PR #52](https://github.com/Polarzen/llm-deployment-lab/pull/52)。

[中文任务书](roadmap/PHASE_40_GOAL.zh-CN.md) · [实验手册](PHASE_40_EXPERIMENTS.md) · [架构](architecture/TRIPLE_PARALLELISM.md) · [逐项验收](PHASE_40_TEST_REPORT.md) · [自动证据](evidence/phase40/local-automation.json)

## 使用与结论

从「实验工具 → 专家并行 → TP+PP+EP 混合推理」打开 TR01。八卡按两段、每段两组、每组两通道排布。串行 136 步，独立流水 99 步。选首次 PP 交接，可以看到两条同向通道须依次完成。共享主机使交接缩短 3 步，S1 分发又因 S0 的前包等待 3 步。改用 TR03 的反向流量后共享列为 96 步。

TR05 与 fit 对照 975/976 B 的整列准入。TR07 演示步 33 只发送 8 B 的半包。TR12 从 64 次交付定位至 H 第 8 位置、第 16 层，支持前包和焦点返回。全部数量为离线教学模型的逻辑步与字节。并行度固定 2×2×2，按批保留 KV，轮间反馈按零成本计。真实集群性能需另行测量。

## 存档与兼容

显式保留每场景配置或收录比较才升级到 v20。工程全局最多两条比较，受 1 MiB 限制。打开后独立复算并报告首差。删除 Phase 40 内容后按剩余数据降版，TE11 v19 原件逐字节还原。保留 TP+EP 入口及旧批量实验资格。

## 验收和交付边界

从 `codex/phase-39-tensor-expert` 的 `c03f5839652c9d4e8a87bcaf630493849e616fd0` 分出 `codex/phase-40-tp-pp-ep`。基线 701 项，本期 722 项通过，15 份 TR 参考工程再生一致，四组自动窗口及双进程保存重开通过。验收记录列明联调失败、审查反例和复测。

P40-29 的[四次前台 F8](evidence/phase40/manual-0e41e82/real-scale.json)和[微软拼音「流水实验」](evidence/phase40/manual-0e41e82/ime.json)分别采集于 `0e41e82`。真实系统 125%，页面 100%。两条记录在独立进程重开后均复算一致。降版后的 TE11 与原件逐字节一致。[现场截图、输入判据及复现步骤](PHASE_40_TEST_REPORT.md#人工记录)

P40-30 的[受测头工件与失败复测](PHASE_40_TEST_REPORT.md#远端验证)已登记。同步提交 `53f6368` 纳入 Phase 39 的 `131a8e8`，将现场使用的 F8 和 Tab 焦点修正写回正式脚本，未改动产品代码。归档提交和最终 CI 核验结果见 [PR #52](https://github.com/Polarzen/llm-deployment-lab/pull/52)。目标仍为 Phase 39 分支，[#51](https://github.com/Polarzen/llm-deployment-lab/pull/51) 与 #52 分开验收，均保留草稿。
