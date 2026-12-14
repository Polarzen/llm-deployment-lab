# Phase 3 测试与证据

本地环境：Windows NT 10.0.26200，Node v24.16.0，npm 11.13.0，Electron 45.7.0。冒烟使用真实 Electron BrowserWindow、preload、IPC、文件读写与 React 状态；系统打开/另存对话框的选定路径和确认使用替身。浏览器能力、菜单、视口与真实 GPU 后端是不同验证范围。桌面测试的网络阻断测试不代表完整系统级安全证明。

本地已执行：npm run check（类型检查、Biome、82 项测试通过，失败 0，跳过 0）；npm run example 和 npm run example:phase3；npm run desktop:build。npm run desktop:smoke 在真实 Windows 窗口通过（退出 0，约 61 秒）。CI 在提交后独立复验。测试流程、截图与上传见 [Simulation workflow](../.github/workflows/ci.yml)；[仓库 PR](https://github.com/Polarzen/llm-deployment-lab/pulls) 的 Checks 是最新提交结论和构建输出的来源。

## E01–E12 回归证据

|ID|输入和独立预期|实际与证据|
|---|---|---|
|E01|v1 打开停止、零分配、原项目不改|项目迁移回归和 03-restored-step|
|E02|FP16 4096，8 GiB，需求 8,536,870,912 B|工作区部署及 01-ready|
|E03|8192 历史差 536,870,912 B，GPU 超 483,807,232 B|A/B 回归、02-vram-exceeded、06-ab-comparison|
|E04|增加虚拟显存而不改变需求，停止释放本次分配|A/B 修复回归、07-ab-repair|
|E05|MHA/GQA/MQA 每 token 按 KV 头数，双并发翻倍|workspace-deployment.test.ts 的独立数值和并发断言|
|E06|旧块大小和 Unknown 保留|旧资源证据用例、12-block-layout|
|E07|0/16/32 GPU 层保持守恒、两池各差 1 B 不分配|workspace-deployment.test.ts 的旧账本断言|
|E08|GUI、Shell、JSON、Modelfile 来源与规范化|统一配置回归、10-config-origin|
|E09|仅虚拟白名单命令，不接受未知选项|受限 Shell 集成测试|
|E10|五类故障、组合诊断、清除后手动恢复|故障测试、05-fault-recovery、13-fault-combination|
|E11|原轨迹重算一致，改动定位第一处差异|轨迹测试、08-trace-replay、09-trace-mismatch|
|E12|非法文件、取消/保存失败保持场景及原文件|IPC 冒烟、严格文件/路径/轨迹回归|

## P3-01–P3-12

|ID|操作和独立预期|本地观察与证据|
|---|---|---|
|P3-01|读取 v1、原版 v2 单场景、冻结及带轨迹 A/B|对 3 份原版 v2 校验 SHA 和稳定往返；保持旧规则、停止及零活动分配。tests/phase2-migration-fixture.test.ts，原版 v1 继续由桌面及核心回归覆盖|
|P3-02|64×3，6 块，18/20/22/34 B 每块|108/120/132/204 B，逐块字段可见。tests/phase3-layout.test.ts|
|P3-03|头 77 B、对齐 32 B，120+132+12 B|264 B 和 416 B；去头仅容器 Unknown；48×2 拒绝。p3-mixed-manifest.png 与单元检查|
|P3-04|8192，8 GiB，并发 1，32 层|三组 GPU 需求 9,073,741,824 / 8,822,083,584 / 8,570,425,344 B；失败、失败、内存项通过。kv-layout.test.ts、p3-kv-result.png|
|P3-05|只变上下文、并发、头数或权重精度|线性分项和行边界通过，缓存布局不改权重，无资格布局原子拒绝。kv-layout 与 phase3-workspace 测试|
|P3-06|独立手算三组 N、N+1|N=4500/5878/8472；N+1 缺 20,480/34,816/57,344 B。真实 Lab 逐点重跑与独立小域穷举吻合。p3-context-bound.png 为有既有故障的迁移 B（7508/7509）|
|P3-07|双 Q8_0，8472，VRAM 压力 12,288/12,289 B，清除|余量 0 / 缺 1 / 恢复余量 12,288 B；反查 8472/8471/8472。context-capacity.test.ts、p3-pressure-one-byte.png|
|P3-08|0/16/32 层，池外占用 23/37 B，独立保留与压力|总数 8,285,212,672 B 守恒；16 层各 4,142,606,336 B；各缺 1 B 时重复运行亦不留下当前服务分配；原所有者不变。phase3-workspace.test.ts|
|P3-09|模型上限、无解、元数据、设备、存储与引擎版本|分别有 model-limit、no-feasible-context、metadata-missing、gpu-unavailable、storage-capacity 或 engine-conflict；存储未知时仅内存。context-capacity.test.ts|
|P3-10|经 GUI、Shell、严格 JSON 设置；取消、过期和跨场景|有效布局和容量一致，来源各自保留，拒绝失败不改原输入，确认不启动。phase3-workspace.test.ts、桌面冒烟|
|P3-11|旧 A 冻结，B 切换后对比并显式调整上下文|权重差 0，KV 和 GPU 各少 503,316,480 B；K 和 V 各少 251,658,240 B；边界差 3972 tokens；首差事件 4。独立算例和 p3-ab-exact.png|
|P3-12|v1/v2 轨迹重算、篡改、未知版本、超限、保存失败|新旧轨迹隔离重跑；更改新诊断定位 events[4].diagnostic.rule；坏输入在替换前拒绝，坏目标不替换原文件。phase3-workspace.test.ts、桌面 IPC 回归|

截图只作可见证据；测试对原生事件之后的 DOM 状态断言，PNG 等待两次动画帧并校验非空与去重。Windows GUI 之外的 Linux 桌面未验证。

### Phase 3 Windows 截图索引

- p3-context-bound.png：迁移 B 的 7508/7509 与可用量；p3-context-narrow-125.png：1040×760 内容窗口、125% 应用缩放下的 8472/8473，长数字换行，配置栏可滚动，无页面横向溢出。
- p3-kv-result.png：缓存逐项；p3-mixed-manifest.png：四格式比较后的混合容器。
- p3-ab-exact.png：A 失败、B 通过、精确差额；p3-pressure-one-byte.png：仅 1 B 缺口且账本零服务占用。
- p3-new-trace-match.png 和 p3-new-trace-first-difference.png：新版轨迹的重放通过与首差路径；旧版截图另见 08、09。

新旧烟测验证 3 个非法打开和 1 个失败写入的预期错误。Windows 本地 Electron 在启动时报告缓存目录写入告警，但未影响真实离线流程；未执行修改系统权限等操作。
