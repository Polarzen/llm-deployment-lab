# Phase 26 · 交付状态

结论：**PARTIAL（已有 Windows 实窗证据，尚未完成全部 P0）**。

基线为主分支 PR #29 合并提交 `6539ba0d816d83e66c662a238b093714f5472259`。本阶段在 `codex/phase-26-experiment-reproduction` 分支开发。基础能力包括 A/B 复制兼容修复、v7 记档、三种视角独立复算、按当前条件重新比较和待保存保护。

已在 Linux 上验证 TypeScript、代码检查、领域及工程回归和 Electron 打包入口。这里的打包不代表实际 Electron 窗口验证。[提交 3b6a1ef 的 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50457466880/artifacts/17297486704) 已核实常规入口原生保存、取消、独立重启、原文件保护及 1 B 精确差异；并包含真实窗口尺寸、键盘导航和 125% 页面缩放。系统级 125% 显示缩放、真实中文输入法及其余 P0 仍待验收。[Windows 归档生命周期工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50459617513/artifacts/17298442275) 另外验证恢复 B 后仍可按历史条件复算、轨迹开关及独立重放、改名、取消删除和删空回到 v6。参阅[实验手册](PHASE_26_EXPERIMENTS.md)及[测试证据索引](PHASE_26_TEST_REPORT.md)。不合并、不发布、不启动下一阶段。

[提交 f417df1](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50465086190) 的 Ubuntu、Windows 全量及 Windows 调度全部通过；[同次 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50465086190/artifacts/17300761445) 已下载复核。

[提交 031d1c1 的三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50487117152) 均通过，[同提交工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50487117152/artifacts/17309730734) 已核对独立进程重开、原生退出保护、Windows 文件系统拒写保留原件及延迟保存期间保留新改动。仍待补齐 P0 组合，以及真实 Windows 系统级 125% 与中文输入法证据。
