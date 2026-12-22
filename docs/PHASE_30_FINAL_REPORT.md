# Phase 30 交付报告（候选 / PARTIAL）

项目：LLM Deployment Lab。Phase 30 多模型实例与请求路由。基线 f43d1d0（Phase 29 PR #34 已合并）。独立分支 codex/phase-30-instance-routing。

新增多实例冻结来源、共享物理池计费、轮询/最少活跃/资源感知、离线单次重派、时间轴、v10 独立历史及复算。保持已有正式部署、独立 A/B、离线模拟、安全边界和旧档兼容。项目不进行真实推理、训练或 GPU 探测。

开发期领域/文件、自动桌面和真实 Windows 原生重启已有初步证据，详见 [测试报告](PHASE_30_TEST_REPORT.md)。最终人工输入法、完整 P0、最终 SHA 与远端 CI 尚未核验，不能提前报告 PASS。远端草稿 PR 仅在授权后提交；本阶段不得自动合并或开始 Phase 31。
