# Phase 26 · 交付状态

结论：**PARTIAL（已有 Windows 实窗证据，尚未完成全部 P0）**。

基线为主分支 PR #29 合并提交 `6539ba0d816d83e66c662a238b093714f5472259`。本阶段在 `codex/phase-26-experiment-reproduction` 分支开发。基础能力包括 A/B 复制兼容修复、v7 记档、三种视角独立复算、按当前条件重新比较和待保存保护。

已在 Linux 上验证 TypeScript、代码检查、领域及工程回归和 Electron 打包入口。这里的打包不代表实际 Electron 窗口验证。[提交 3b6a1ef 的 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50457466880/artifacts/17297486704) 已核实常规入口原生保存、取消、独立重启、原文件保护及 1 B 精确差异；并包含真实窗口尺寸、键盘导航和 125% 页面缩放。该批早期工件未覆盖系统级 125% 或真实中文输入法。[Windows 归档生命周期工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50459617513/artifacts/17298442275) 另外验证恢复 B 后仍可按历史条件复算、轨迹开关及独立重放、改名、取消删除和删空回到 v6。参阅[实验手册](PHASE_26_EXPERIMENTS.md)及[测试证据索引](PHASE_26_TEST_REPORT.md)。不合并、不发布、不启动下一阶段。

[提交 f417df1](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50465086190) 的 Ubuntu、Windows 全量及 Windows 调度全部通过；[同次 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50465086190/artifacts/17300761445) 已下载复核。

[提交 031d1c1 的三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50487117152) 均通过，[同提交工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50487117152/artifacts/17309730734) 已核对独立进程重开、原生退出保护、Windows 文件系统拒写保留原件及延迟保存期间保留新改动。该批早期工件不包含真实系统缩放和输入法的定向验证。

## Windows 实窗复验

精确提交 `66911217196f84c65dde58afdd5daa9ee4d448f2`：[Ubuntu、Windows 全量及 Windows 调度 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50599221470) 三项通过。原生 Electron 实测系统 125%、页面 100% 时外窗 1040×760 DIP，真实微软拼音同一键盘链路完成收录、复算、取消与焦点归位；系统 100% 三个尺寸通过。原生保存及独立重开 PID 18744 → 55760。系统已还原 150%。本地证据包校验值、失败和复验细节见[测试索引](PHASE_26_TEST_REPORT.md)。

[PR #30](https://github.com/Polarzen/llm-deployment-lab/pull/30) 保持草稿。当前实窗门槛已有证据；复制失败回滚、完整输入和来源组合、以及并发／迟到路径等仍按 P0 表逐项核对。
