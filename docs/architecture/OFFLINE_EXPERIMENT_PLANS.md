# 离线单变量计划 · Simulation

计划是独立 UTF-8 JSON（.llmplan）。历史项目使用 v1，Phase 16 项目 schema 4 使用 v2。必需字段：kind=llmlab-sweep、version、projectSchema、scene、resourceRule、kvLayout、axis、values、budget.maxPoints。每层拒绝额外及重复键；16 KiB、深度 8、1–64 个无重复显式整数。保留录入索引，实际按升序运行。不得转换类型、把合法但资源不足的点删掉，或自动运行导入的文件。三个轴是 context、parallel、gpuLayers；沿用模型和部署校验。

绑定读取已打开项目的**外层** schema（不是内嵌 workspace 的 v1）；新项目显示当前可写格式，另存后显示写入格式。检查场景存在及资源规则/KV 完全一致。历史 FP16 的 A 不因打开 v3 就更新到 Phase 3 K/V。计划不包含宿主路径、系统命令、表达式、远端引用或第二变量，不调用 Deployment Shell。

预览固定输入包括来源、几何、版本、精度、虚拟拓扑、容量、预留、外部占用和故障。与上一批基线不同时重新核对。源场景必须已配置、idle 且没有该引擎残留分配。冻结 A 允许只读运行。对每点从同一已验证状态分叉，通过 Workspace 正向队列与分配提交；没有临时 A/B、部分分配或写回。其他所有者的占用被保留且只扣一次。源值缺席时单独复算，至多 N+1 次正向运行含此对照；取消在点边界保留已完成点。切换场景、重开项目、重建工作区或改变 revision 会使旧结果无法应用。

选择完整批次中可安全应用的点只创建预览。确认再次检查工作区实例、场景、外层版本、revision、冻结和 idle；只更新轴字段和对应来源。资源不足的合法参数可用于复现；前置条件或证据不完整的点禁止应用。确认后不会运行，需手动 Run。


## Phase 16

v2 binds to project schema 4, including a legacy scene inside a mixed project. Fixed baseline resourceRule identifies either a legacy rule or one of the two new cache rules, which require f16-f16. Framework is not a fourth scan axis. Incompatible gpuLayers points are rejected by source preflight and never normalized silently.

## Phase 17 扩展

计划 3 绑定 schema 5 项目；已打开旧来源出现新语义时必须另存后再绑定。计划不新增专家扫描轴，原三轴不变。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：计划版本 4

正 S 作为固定的方案输入，不增加扫描轴。原 context、parallel、gpuLayers 轴保留。C<S 或其他非法点逐行记录，不缩短 S、不终止整批。应用前复核候选和版本。


## Phase 29 · v5 组合计划

v1–v4 单轴不变。v5 要求目标场景自身具备 2–4 卡正式有序分片，分片基础 v8 或 v9，历史调度记录不能代替当前 `gpuPlacement`。文件外层、内部基础版本与工作区当前配置独立核对。C/P/层向量三个显式集合先验证重复、整数、规则及 N≤64，再按 C、P、向量逐元素升序执行，保留原索引。计划只含虚拟 ID 和数值负载。每个候选 forkIdle 后通过正式配置及 Run 检查，额外基线独立标记；部分批次无应用票据。通过或明确失败复现才可在同可编辑场景一次提交 C、P、分片。旧单卡路径保持阻断多卡来源。
