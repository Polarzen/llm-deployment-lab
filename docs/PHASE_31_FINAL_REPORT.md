# Phase 31 · 交付报告（候选）

最终状态 PASS。PR #36 已合入 main c54fe0b，[最终 PR CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51318314681) 和[合并后主线 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51375276463) 均 3/3 成功。下方保留候选历史。

当前验收：30 项 P0 的本地功能、真实桌面与 C04 口径均已核对通过；初次远端 CI 三项成功。最终证据提交的 CI 尚待终态，最终结论以 PR #36 最新检查为准。历史候选状态保留以便审计。

阶段结论：PARTIAL，功能与本机验证正在推进。基线 main 71f3f6a（PR #35 已合并、合并后 CI 三项通过）；分支 codex/phase-31-cluster-scheduling。当前未取得远端终态，不将测试初验描述为完整交付。

已实现：独立多主机节点、逐池资源账单、精确直连传输、四策略、故障及两次尝试限制、事件观察、v11配置和记录、独立复算、可打开合成参考。原单机路由、调度、批量保留，运行期离线。参见架构 CLUSTER_SCHEDULING 与实验手册。

初验包含 384 项全量检查及后续独立领域/文件扩展，真实 Electron 与原生对话框独立进程使用合成文件。最终结论以测试报告的精确提交、真实系统125%、微软拼音、远端 Windows/Ubuntu CI 为准。C04 原手算存在同方向重叠，按严格规则返回等待1/交付9，待所有者复核口径。未完成验收前不标 PASS；不自动合并、发布或进入 Phase32。

2026-12-23 本地推进：独立候选已通过 396/396 开发期全量、C01–C10及满规模合成样本（134076 B，不含额外换行）、实际 Windows Electron 四组自动尺寸、受控 IPC 写失败、原生独立重启、Phase29/30旧实窗及旧格式。最终候选 SHA 与结构证据见测试报告。剩余真实系统125%与人工微软拼音、远端交付授权及最终 Windows/Ubuntu CI；保持 PARTIAL。

14:44 暂存本机候选：fd062634e75de1f4a5a446386eabacef868939bb，396/396 自动化、22项集群真实Electron自动交互全部通过，应用与382b551一致，后者原生独立重启41436→41812成功；另有Phase29/30真实回归证据。所有本机候选记录已归档，最终交付状态仍为 PARTIAL。等待真实系统125%/微软拼音输入与远端交付授权、最终CI，不自动合并或进入下一阶段。

## 19:13 正式人工验收及所有者确认

- 受测提交：8251adb1fc74389e2c64b50217ebe70e49e4a2fc。真实系统缩放由所有者手动设置为 125%，无强制设备比例参数；Electron PID 53572，DPR 1.25、页面缩放 100%、Win32 1039×759 DIP（目标 1040×760，容差 2 DIP），无横向溢出，22 项自动实窗检查全部通过，外层进程 54812 exit 0。已提示恢复原 150% 设置。
- 真实微软拼音人工操作：外层进程 6652 exit 0，原生独立进程 47616 → 45604；原生保存、取消、重启及 v11/v10/v9/v8 回归通过。真实 trusted compositionstart、Process/code Enter/keyCode 229（composing=true）、insertCompositionText “实验” 和 Tab 均有记录。imeCompositionEnterObserved、imeNoAccidentalAction、osImeTested、pass 全部为 true。组合 Enter 未误触发业务操作，正常主动收录通过。
- [真实系统 125% 与微软拼音、原生保存和重启证据](evidence/phase31/8251adb/)：JSON 和应用截图，不使用页面模拟缩放或程序注入代替人工验收。
- P31-13/C04：2026-12-23 19:13 所有者明确同意按同向串行、不可抢占规则验收；B 回传 [5,7)，C 只能 [7,9)，A/B/C 正确交付步为 5/10/9，C 返回等待 1 步。原任务书保留不改，差异透明记录；此项通过。
- P31-29：真实 Windows 125% 与微软拼音通过。P31-30：独立草稿 [PR #36](https://github.com/Polarzen/llm-deployment-lab/pull/36) 已创建；候选 8251adb 的 [CI 51302048364](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51302048364) Windows 全量、Ubuntu 全量、Windows 调度专项全部成功。最终证据/报告提交后须跟进该提交 CI 至终态；在 PR 中记录最终结果，不自动合并、不启动下一阶段。
