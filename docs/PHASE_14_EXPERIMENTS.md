# Phase 14 · 工作台验收索引

[任务书](roadmap/PHASE_14_GOAL.zh-CN.md) · [实测与前后截图](PHASE_14_TEST_REPORT.md) · [交付范围](PHASE_14_FINAL_REPORT.md)

在 [PR](https://github.com/Polarzen/llm-deployment-lab/pull/17) 的最终提交打开 Simulation 工作流，下载 windows-desktop-evidence。表中 PNG 位于 dist/desktop-smoke，省略前缀 p14- 和扩展名。另一个独立进程在同目录使用 p14-restart- 前缀。原始数据取 phase14-normal-process.json 和 phase14-restart-process.json，比较结果取 phase14-results.json 和 phase14-restart.json。

- [核心断言](../tests/workspace-identity.test.ts)、[离线示例](../examples/phase14.ts) 使用真实 Workspace 动作。
- [共用窗口流程](../desktop/diagnosis-smoke.cjs) 从空白搭建、拒绝、推进、筛选、修改和停止。[新增窗口流程](../desktop/identity-smoke.cjs) 测固定夹具、重复名称、软件按钮、规格和样式。
- [既有诊断测试](../tests/deployment-diagnosis.test.ts)、[工作区回归](../desktop/smoke.cjs) 继续验证故障、边界、冻结和重放。

|编号|输入与预期|实测结论与证据|
|---|---|---|
|P14-01|单字符 ID、唯一名、与角色同名，保留必要标识|RAM 保持短名，GPU 账单无重复角色。核心 01–03、narrow125-failure|
|P14-02|两台本地模型末六位 123456，反转顺序仍能绑定第二台|两种顺序得到 [123456#1] 和 [123456#2]，第二台接 LOADS 并承受故障。示例、duplicate、duplicate.random|
|P14-03|80 字符 ID、120 字符中文名、大小写、仿标签与跨类型重名|裁剪后映射仍唯一，展开可读完整名称，选中值不变。核心 01–03、long、duplicate.longDetails|
|P14-04|核实关系后切换 LOADS，预选与断开不能误操作|先核对原边，连接后核对完整边 ID、类型、方向和第二台模型。edge、raw.edges、duplicate.description|
|P14-05|部署、故障和筛选指向第二台同名设备|三处 value 一致，missing14 与目标分开，事件定位到第二台。duplicate.faultEntry、accessibility、duplicate.selected|
|P14-06|缺 LOADS 与两种软件，定位不提交|预选后核对两个值，软件定位 revision 不变，登记一次加一后可运行。loads、register-llama.cpp、register-ollama、focus|
|P14-07|七设备 8 GiB、8192，摘要可见且无裸 UUID|483,807,232 B 和两个操作均需 0 滚动，存储未验证。narrow125-failure、geometry.narrow125|
|P14-08|常规与 1040×760 的两档缩放，实测裁剪与遮挡|三组页面宽度均未超视口，主操作通过祖先交集和点命中。geometry、normal-failure、narrow100-failure|
|P14-09|展开设备、边、历史分配并收起|可选中文本，aria-controls 关联正确，ownerId 和设备 ID 匹配。narrow125-expanded、edge、history-owner、ownerEvidence|
|P14-10|摘要 → #5 → GPU → 身份 → 逐段返回|真实键盘与鼠标先回事件按钮，再回摘要按钮。focus、narrow125-returned|
|P14-11|隐藏选择、解除、反查、清空|隐藏提示得到焦点，反查保留 #5 与 #6，清空恢复六项。共用窗口流程、ledger|
|P14-12|4 GiB RAM，直接命令替换同一个 #6|GPU 失败后切至 RAM 缺口 4,241,903,616 B，跟随新运行，旧展开与定位已清。direct、raw.additional.replaced|
|P14-13|单步、暂停、继续、停止、复位和拒绝|推进保留 #1，取消与非法命令不追加完成记录。核心 12–13、共用窗口流程、raw.pair|
|P14-14|纯 CPU、不可用、未检查、未知、恰满与 0 B 分项|未挂载忽略 0/0，占满时仍显示恰满。核心 14、cpu、raw.additional.exact、既有故障测试|
|P14-15|只换 host → gpu 的 CONTAINS|GPU 关系已变，两次 RAM 预算差均为 −4,241,903,616 B，变化 0 B。reconnected、raw.additional.reconnect|
|P14-16|删除重建同 ID、再换 CPU 边、有限记录|失效持续，公共依赖和记录缺失均阻止相减，原名保留。核心 15–16、示例、既有诊断 14–15|
|P14-17|查看与返回、未保存输入、A/B、冻结、重新打开|输入字节复核通过，草稿保留，B 起始无历史，A 保留两条且只读。comparedBytes、failedRevision、工作区回归|
|P14-18|空白七设备六边，8 → 12 GiB，Stop|新增从 0 到 9,073,741,824 B，Stop 后归零，历史保留。built、narrow-comparison、raw.commits、raw.released|
|P14-19|两次独立进程重新搭建，验证可访问名称和真实 ID|不同 PID，先核对完整对象、边与所有者，再按已验证角色比较。accessibility、raw.ids、raw.edges、raw.owners、两份结果 JSON|
|P14-20|旧 18 入口、离线示例、双平台与文档|见测试记录、工作流最终提交与证据包。无新权限、依赖或项目字段|
|P14-21|六参考、三合成、自定义长 ID，选择后保存重开|逐项核对选中值与详情，标称 0.6B 与 751,632,384 分开，冲突名称只显示登记 7.5B。catalog、raw.additional.specs、model-details|
|P14-22|两种基础布局，改层范围、rank、量化再恢复 gqa|布局为约 5.8B 和约 0.000484B，gqa 复跑缺口不变。核心 21–22、narrow-small-mha-v1、raw.additional|
|P14-23|浅色系统偏好中打开深色工作台和微调五层|样式、焦点、错误、禁用、未知和图表均采样。theme、narrow-error、narrow-unknown、narrow-sequence-example、narrow-transition-toggle、narrow-sensitivity-toggle、narrow-capacity-toggle|
|P14-24|常规、窄窗、反复切换与重启|实测后缀宽度可容纳，返回保留上下文草稿 7777 和选中 ID。normal-model、narrow-model、catalog、两轮结果|
