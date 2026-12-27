# Phase 36 · 交付报告（候选）

- 起点：Phase 35 main 26f4ad0，PR #43 合并及 CI 3/3。工作树独立，分支 codex/phase-36-expert-load-balancing。教学分支未变更。
- 当前已实现静态主份/额外份、冻结热度、自动整数规划、逐层唯一去向、四列事件模拟、方向与资源守恒、独立 v16 配置/历史与复算、桌面工作台和原生重启入口。
- 17 个参考工程位于 examples/phase36-reference；最大 grid 470324 B，低于1MiB，慢链路工程110429 B，快链路109020 B。源/脚本提供可重算输入，主机生成耗时仅为开发工具测量。
- LB09/LB10 原始同机方向与任务书手算有明确差异，已保留规则正确的原配置及显式禁用同机方向的 table 变体，并记录独立断言；所有者已确认双拓扑口径。
- 状态：29/30 证据完整，最后一项等待最终证据提交 CI，见 [测试报告](PHASE_36_TEST_REPORT.md)。最终应用 f0fcd52 真实 Windows 125%、微软拼音、深色主题及独立重启均已通过；LB09/LB10 口径已确认。最终候选 CI 及工件索引以 PR #45 为准。
- 保持离线、合成模型、不执行运行期宿主命令、不真实训练/推理、不下载权重、不恢复课堂模块。禁止自动合并，不启动 Phase 37。

候选应用 SHA 1e64fd8ef6a90470b8fd316b7bfa3e6de7404025 的自动 Windows 实窗和原生重启均 PASS，受测进程 40692、30248；候选证据、合成原件摘要与截图在 docs/evidence/phase36。此为历史候选；人工证据见下文，最终报告头 CI 待核实。
## 提交后独立复核（应用 SHA 96ed52a124537f5c169c1d5a1c000e2626721f12）

- P36-05：采样热度必须为实际采样输出位置数乘以 M×K，正数、整除且最多64个位置。拒绝未经来源支持的伪造计数。
- P36-26：故障后按实际已交付位置与覆盖表逐逻辑专家独立核算；分项正负偏差不得以总数抵消。复算列之间让出执行权并检测取消。
- 全量检查 569/569；17份参考工程重新生成与原文件摘要逐一一致。真实 Electron 自动窗口 PID 8060 通过，原生保存、独立进程重开 PID 37696→47256 通过；v16 336921 B，SHA256 0ffd0f3cdc8930ea93b32855a74b90d1a36127ba8002354b52c3312639bc21e9。
- 新证据见 [复核目录](evidence/phase36/review-96ed52a/)；后续真实系统125%、微软拼音已通过，详见下方更新。


## 2026-12-27 Windows 人工实机复验（应用 SHA 96ed52a124537f5c169c1d5a1c000e2626721f12）

- P36-29：真实 Windows 显示缩放125%，非强制缩放，页面100%，DPR 1.25。两个真实窗口目标1040×760 DIP，实际1042×762 DIP（两轴均在±2 DIP内），根页无横向溢出。PID 54740，LB09-table、LB12长时钟及最大候选/网格通过。[真实缩放证据](evidence/phase36/manual-96ed52a/p36-real-54740.json)。
- 所有者使用微软拼音真实输入“副本实验”，100个输入事件，包括受信任 compositionstart 和组合中 Enter（key=Process、code=Enter、keyCode=229、composing=true），最终 Tab 后名称正确。明确收录与确认各一次，无额外记录，保存原生文件、取消、重启后两记录独立复核与旧 EP/HP 回归均通过。PID 36620→17452，osImeTested=true；文件336920 B，SHA256 f9d1fc9f1e9c20862a2b6200dcc2fb095e846d42671797fa7919268b1f0dac66。[拼音与重启证据](evidence/phase36/manual-96ed52a/p36-ime-36620.json)。
- [截图和完整哈希清单](evidence/phase36/manual-96ed52a/SHA256SUMS.txt)。此前候选 a571d50 的 [CI 51975637172](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51975637172) Ubuntu、Windows、Windows scheduling 3/3 成功；工件 windows-desktop-evidence 17922554712、windows-scheduling-evidence 17922533829 均对应受检提交。此次证据与报告提交之后须复核最新 CI。
- P36-19/20：正常 LB09 就近1248、table 变体1152；两者均448消息、3,670,016 B，发送及返回各384步。96步差额来自每层R0处理4或3次选择，32层×3步。原始任务书保留，所有者已确认手算1152及LB10的1151/1152仅作用于禁用R1→R0的table变体。


## 所有者确认的任务书口径（2026-12-27 08:21 UTC+08）

保留原始任务书与第6.1节分派规则。第7.9–7.10节手算及 P36-19/P36-20 中的1152与1151/1152边界专指显式禁用 R1→R0 同机方向的 LB09-table / LB10-table；原始 LB09 启用全部方向仍为1056/1248/1152/1152。两种拓扑均执行独立断言；就近列均为448包、3,670,016 B，分发和回送各384步，R0每层处理四或三次选择导致32层共96步的计算差。该澄清既不修改算法，也不放宽原始资源、事件及故障守恒要求。所有者明确同意此口径。


## 2026-12-27 所有者反馈：深色界面一致性复核

- 用户在刚完成真实拼音/记录验收后指出浅色界面不一致。根因为共享实验面板和旧 TP/HP/EP 编辑与结果组件仍使用浅色背景、文本与原生控件 scheme；Phase 36 结果表又混用暗色表头，导致文字难读。
- 应用修复 SHA f0fcd52f21887cf827389736866106f7f41fda6d，统一使用全局深色主题令牌，覆盖复制均衡、EP、TP、TP+PP 的表格、历史、编辑、结果、弹窗、选中和警示状态。不改分派、计算、归档或输入业务代码。
- 全量 569/569，通过 TP、Hybrid、Expert 旧版真实 Electron 自动回归，Phase36 自动四窗口及原生保存与两个独立进程 7320→49728 通过。新增对真实 DOM 的颜色/对比度断言：空白布置、确认窗口、完整布置、四列结果、历史及旧 EP 六类实窗均 dark、文字最低对比度6.0847:1、无浅色背景或低对比度违规。证据 [theme-f0fcd52](evidence/phase36/theme-f0fcd52/)。
- 原真实系统125%与微软拼音验收应用为此前 96ed52a，证据仍保留；主题修复版 f0fcd52 已完成真实缩放及拼音复验，证据见下一节。

## 2026-12-27 08:59 深色修复版最终实机复验（应用 SHA f0fcd52f21887cf827389736866106f7f41fda6d）

- Windows 系统真实 125%（DPI120），页面100%，DPR1.25，两个目标1040×760 DIP 窗口实际1042×762 DIP，未强制倍率、无根页横向溢出，PID38932，PASS。六类页面（空白编辑、确认弹窗、完整编辑、四列结果、归档历史、旧专家）均为 dark，最低文字对比度6.084744882:1，违例为空；LB02、LB04–07、LB09-table、LB12、候选及网格均通过。[真实缩放 JSON](evidence/phase36/manual-theme-f0fcd52/p36-real-38932.json) · [历史截图](evidence/phase36/manual-theme-f0fcd52/p36-real-history-dark.png) · [结果截图](evidence/phase36/manual-theme-f0fcd52/p36-real-grid-result.png)。
- 所有者在此版原生 Electron（非合成输入）用微软拼音输入“副本实验”，102 个事件（36 keydown、3 compositionstart、30 compositionupdate、30 input、3 compositionend），受信任组合期间 Enter（Process、keyCode229、composing=true），Tab 后明确键盘收录及确认。Win32 选取器取消、保存和打开；独立重启 PID43044→19620、两条记录与复算、旧入口验证均 PASS，osImeTested=true。原生工程336920 B，实测 SHA256 0e036854cac9137a5e978a48b14f77c39fe0820f0d841e7019017a6e40bb7946，符合1MiB上限。[拼音、保存及重启 JSON](evidence/phase36/manual-theme-f0fcd52/p36-ime-43044.json) · [重启截图](evidence/phase36/manual-theme-f0fcd52/p36-ime-reopened.png) · [证据哈希](evidence/phase36/manual-theme-f0fcd52/SHA256SUMS.txt)。
- 主题自动证据提交 332cb675dde3a635bef3668c00216874f9a09491 的 [CI 52031980911](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52031980911) Ubuntu、Windows、Windows scheduling 全部成功；同头工件 17944954697 与 17944943409 未过期。此次人工证据与报告为文档提交，未修改应用；最终文档头 CI 终态及匹配工件以 PR #45 更新为准。
- P36-01–29 验收证据完整，P36-30 尚待本次证据提交后的最后一次 CI。此前证据全部保留；最终结果以 PR #45 审查时的最新提交为准。
