# Phase 6 交付报告 · Simulation

## 范围

完成 Phase 5 目录身份、矛盾结论、课堂题型适用性与单侧证据修复；在独立工作树实现教师备课、学生核对作答、双格式公开证据及四套三文件练习。产品不下载、加载或运行真实模型，无联网、宿主命令和项目写入。独立 PR 进入所有者审查，不自动合并或进入 Phase 7。

## 验证基线及修复

基线为 Phase 5 PR #6 合并提交 1d2244e1283a6f44507bcf3192f2097f28f10e0d；Git 树 9062110e5da8b56936dc041253570db85e22ec33。main 的 [Windows / Ubuntu CI 49436124586](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49436124586) 均成功。核对了 [PR #6 目录模型审查](https://github.com/Polarzen/llm-deployment-lab/pull/6#discussion_r4922734649)；在本分支用独立提交 421d054 复现并修复，不改写已合并 PR。

正式导出：qwen3-0.6b 与 qwen3-4b 保留 ready；qwen3-8b、qwen3-14b、qwen3-32b、qwen2.5-72b 保留 failed。旧版误拒 qwen3-0.6b、qwen3-4b、qwen3-32b；修复后六份全部可复核。错误 ID、revision、来源、层数、头维与 maxContext 按字段拒绝。8473 的 GPU_MEMORY_EXCEEDED 不能支持伪造的 device-unavailable；保留合法的组合故障。不再以两侧模型上限默认判左，也不把取消说成缺少稀疏邻点。单侧显存数值和缺项原因按本侧证据展示，不补零。

Phase 6 PR 审查另发现普通摘要可覆盖已绑定清单。本地先复现，再让摘要和批次导出共用活动输入写保护；Windows 回归确认两条路径均拒绝写入，清单原字节不变。

## 合同、操作和回归

- [课堂文件 v1 合同及独立向量](architecture/CLASSROOM_MANIFEST.md)
- [教师、学生操作手册及四套文件路径](PHASE_6_CLASSROOM_GUIDE.md)
- [P6-01 至 P6-20 验收与证据索引](PHASE_6_EXPERIMENTS.md)
- [自动化测试、桌面与独立进程](PHASE_6_TEST_REPORT.md)
- [Phase 7 候选](roadmap/PHASE_7_GOAL.md)

分支 codex/phase-6-offline-classroom。PR 最新头的提交 SHA、两平台检查、Windows 证据制品与整体终态见本交付 PR；本文件不预填尚未完成的远端检查。Windows Electron 通过实际沙箱、preload、IPC、文件和 UI；只替代原生文件对话框。Ubuntu 仅核验核心/示例。内容一致不等于来源真实、学生身份可靠或独立作答，也不说明真实引擎兼容或性能。
