# Phase 3 离线实验手册

安装依赖后可在断网环境复算。需要 Node 24.16.0 或与清单相容的 Node 24。
首次准备：npm ci --ignore-scripts --no-audit --no-fund；再执行 node node_modules/electron/install.js 安装固定版本桌面运行时（首次安装需要官方分发网络）。
验证：npm run check；npm run example；npm run example:phase3；npm run desktop:build；npm run desktop；npm run desktop:smoke（Windows 真实窗口）。不需要引擎、模型、API key 或管理员权限。

## 从不足到边界

1. Windows 桌面打开 examples/phase3-resource-reference.llmlab。A 已冻结，旧版 FP16；B 已按新规则配置双 Q8_0；两者均停止，上下文 8192、并发 1。
2. 在 A 点 Run。展开 Phase 3 面板和账本：K/V 分别为 536,870,912 B，GPU 要 9,073,741,824 B，超出 483,807,232 B；当前服务分配 0 B。切到 B，Run：K/V 各 285,212,672 B，GPU 需求 8,570,425,344 B，余 19,509,248 B。A/B 比较显示 KV/GPU 各减少 503,316,480 B。存储 Unknown。
3. 停止 B。先选 q8_0-f16，预览后确认。手动 Run：缺 232,148,992 B。再次停止并改回 q8_0-q8_0，预览确认。也可用 Shell 预览、确认，或用虚拟 JSON 草稿预览后确认。
4. 点击查询容量上限；应展示 N=8472（余 12,288 B），N+1=8473（缺 57,344 B）。先只预览，确认后检查 context=8472 和仍为 idle。手动 Run，再 Stop。将 context 改到 8473 后手动运行，验证失败，恢复到 8472。
5. 停止并在故障计划启用 run 时长的 VRAM 压力 12,288 B；8472 恰好通过。停止、清除该故障，加入 12,289 B；8472 失败且 GPU 缺 1 B。停止并清除故障，手动运行恢复。
6. 展开教学清单：比较 64×3 的四种块布局，选择混合默认值后得到 264 B 载荷、416 B 合成容器。删掉 synthetic 对象时只失去容器认识；将量化行宽改为 48 时拒绝。保存教学输入，再用“保存 / 另存为”保存项目。重新打开，确认只加载输入，所有场景为停止状态。
7. 另打开 examples/phase1-reference-v1.llmlab 和 examples/phase2-migration 下三份原版夹具；查阅迁移和轨迹。选中历史轨迹，显式重放。不要覆盖原件。更改任意证据并另存可产生首差；未知版本在替换场景前即拒绝。

## 操作语法

Shell：config set kvLayout q8_0-q8_0、config kv confirm / cancel、resource explain、capacity context、capacity apply / cancel。用 service stop 释放当前服务，再用 simulate 明确重跑。
虚拟 JSON：在 /config/phase3.json 保存 {"context":8192,"kvLayout":"q8_0-f16"}。先看 config diff /config/phase3.json，再 config apply /config/phase3.json。旧 JSON 未指定 kvLayout 时保留场景当前资源规则。真实引擎参数不参与本教学功能。

[验收记录](PHASE_3_TEST_REPORT.md) · [计算规则](architecture/RESOURCE_ESTIMATION.md)
