# Phase 13 · 部署拓扑与故障诊断

[草稿 PR #16](https://github.com/Polarzen/llm-deployment-lab/pull/16) · [20 项证据](PHASE_13_EXPERIMENTS.md) · [运行记录](PHASE_13_TEST_REPORT.md) · [完整目标](roadmap/PHASE_13_GOAL.zh-CN.md)

基于 Phase 12 合并提交 6aa48e9。工作集中在现有单机 Simulation 工作区，保留设备库、画布、部署表单、受限 Shell、轨迹和高级工具。共享拓扑解析供执行和启动检查使用。复用 Lab 的已提交事件、资源检查与分池函数。诊断通过 Workspace 提交观察点留存，未新增执行引擎、存储格式、后台服务或 IPC。

## 从失败到修复

空白场景的设备与连线建立见 [README](../README.md)。缺 LOADS 时确认已选的引擎和模型，再由用户连接。8 GiB 主例的 #5 显示需求 9,073,741,824 B；#6 为 GPU_MEMORY_EXCEEDED，缺 483,807,232 B。实际定位来自主机指向 GPU 的 CONTAINS，未分配的原因是整次提交取消。12 GiB 的 #6 为 SIMULATED_SERVICE_READY，余 3,811,160,064 B。两次检查可用量和差额都增加 4 GiB。Stop 释放引擎分配，历史账单保留。两轮均未验证存储。

在最新 Windows 证据包中，依次查看 p13-built.png、p13-loads.png、p13-failure.png、p13-ledger.png 与 p13-comparison.png。窄窗另看 p13-narrow-failure.png 和 p13-narrow-comparison.png。独立进程截图以 p13-restart- 开头。账单和设备身份由 phase13-results.json、phase13-restart.json 及两份原始进程记录支持。

## 范围和交接

- 每场景只保留当前会话最近两个完成结果，使用实际生效设置。切换项目不继承，导入和回放不登记为现场运行。失效绑定不跳转，未知证据不填零。
- 保持单主机、单 GPU 创建限制。多 GPU 选择仅在独立解析器输入验证。真实硬件表现、吞吐、延迟未测量。证据只使用合成数据。
- 本地 190 项测试、11 个示例、生产窗口及 18 个 Electron 脚本通过。双平台检查和审查按草稿 PR 最新提交核对。未合并或发布。
- 后续仅保留一个候选问题。窄窗中完整 UUID 挤占诊断区，如何在保持同名设备可辨与完整身份可查的同时减少滚动？未启动下一阶段。
