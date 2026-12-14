# Phase 0 · 基础与可行性结论

本地验收通过。Windows 单机上可以用零运行时 npm 依赖的 CLI 复现一项部署配置何时超过虚拟硬件预算。最终交付分支为 phase/0-foundation，目标为 main。提交和 CI 以 [仓库 PR](https://github.com/Polarzen/llm-deployment-lab/pulls) 记录为准。未自动合并或发布。

## 起点

2026-12-14 由 GitHub API 和 git ls-remote 核实 [Polarzen/llm-deployment-lab](https://github.com/Polarzen/llm-deployment-lab) 为公开仓库，main 指向 [35e4f09](https://github.com/Polarzen/llm-deployment-lab/commit/35e4f09bd79cdd4bccbb1a2f1d74cb189fbd93ba)。启动目录为空且未初始化 Git，就地克隆后工作树干净。原有文件仅 README.md、Apache-2.0 LICENSE 和 Python 风格 .gitignore。保留原介绍和许可，追加启动说明和忽略规则。为避免泄漏私人路径不记录绝对目录。

本机 Git 2.54.0.windows.1、Python 3.14.5、Node 24.16.0、npm 11.13.0、pnpm 11.25.0。vswhere 找到 Visual Studio 2026 Build Tools 和 Community 的 x86/x64 C++ 组件，当前命令行未暴露 cl 或 msbuild。未找到 rustc、cargo。无需新增系统工具或修改 PATH。

## 结论与证据

[19 项候选比较](research/CANDIDATE_COMPARISON.md) 支持独立实现容量规则和队列。当前只参考算法与命令语义，未复制外部源码。开发工具见[许可记录](../THIRD_PARTY.md)。采用 [C · TypeScript](adr/ADR-001-TECH_STACK.md)、[事件驱动计算](adr/ADR-002-SIMULATION_APPROACH.md)及[单一状态](adr/ADR-003-STATE_MANAGEMENT.md)。[架构](architecture/SYSTEM_ARCHITECTURE.md)与[领域模型](architecture/DOMAIN_MODEL.md)区分当前实现和桌面设计。

|POC|本地结果|
|---|---|
|01 虚拟硬件|CPU、GPU、RAM、存储可查询。显存与内存可改，未知存储为 null|
|02 元数据|合成 Dense MHA、GQA 通过统一转换，缺失或不支持时拒绝|
|03 资源|按字节比较两池，支持比例卸载和双失败，恰好装满可通过|
|04 Shell|规定命令与 llama-server 三参数样例通过，非法参数无部分写入|
|05 虚拟文件|会话内创建、列出、读取，不解析成程序，越界写入和读取均拒绝|
|06 事件|单步、连续、回调暂停、续跑和重置可复现，终态取决于资源计算|
|07 统一状态|Shell 和 API 共享配置，快照重放事件深相等，失败保留在途状态|

详见[测试报告](PHASE_0_TEST_REPORT.md)与[威胁模型](security/THREAT_MODEL.md)。本次没有下载模型权重、启动推理服务或执行训练推理。检查范围内未见宿主命令执行或未授权外联入口。

## 局限与交接

全窗口 FP16 缓存、均匀权重和等层分摊只用于教学。未验证实际后端、复杂量化、激活开销或吞吐率。VFS 是单层会话文本，CLI 同步运行，真正的中途暂停由 API 回调验证。桌面、项目磁盘恢复、实时视图与故障注入仍待开发。停止于本阶段，下一步见[Phase 1 GOAL](roadmap/PHASE_1_GOAL.md)。
