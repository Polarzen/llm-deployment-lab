# Phase 17 · 交付报告

本分支新增离线 MoE/MLA 模型、同设备预算对照、容量观察、故障适用性、版本化的持久化与离线报告。基线为 Phase 16 PR #19 合并后的 `b159313e548b03bbdb9aa75e382ae21aa7806c87`。分支 `codex/phase-17-moe-mla` 独立于 main，使用草稿 PR；交付不授权合并、发布或启动下一阶段。

优先修复了旧报告分量复核、拓扑拒绝、打开/拟写出版本绑定、不可比性导出；补充 TensorRT 草稿精度及实际生效预算来源。使用参考实验的 8 GiB 固定输入，合成 GQA 与 MoE GQA 同样缺 483,807,232 B，切换为相同参数量的 MoE MLA 后缓存减少 771,751,936 B。真实后端能力、工作区、吞吐保持 Unknown。

[验收索引](PHASE_17_EXPERIMENTS.md) · [验证与限制](PHASE_17_TEST_REPORT.md) · [架构与规则](architecture/MODEL_ARCHITECTURES.md)

最终判定必须以 28 项 P0 的相应证据、最新提交的 Windows/Ubuntu CI 与发布在对应 PR 的核对结果为准。尚未验证的条件会明确保留，不能由实现或文档代替。
