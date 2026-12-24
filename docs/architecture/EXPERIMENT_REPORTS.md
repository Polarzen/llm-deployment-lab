# 批量实验报告 · Simulation

报告是只读的独立输出。两种格式基于同一份规范化批次数据，导出不会读取变化后的场景，不会重跑模拟，也不接受任何报告作为计划、项目或命令。UTF-8 单份至多 1 MiB；JSON 统一顺序与换行，数值为安全整数。

- 顶层：kind=llmlab-sweep-report、version=1 或 2（必须等于计划版本）、mode=Simulation、终态、不完整标记和原因；原计划、源基线、单独基准开销、固定证据、场景和规则、完成数量、规范序、采样最大值及可复核的上下文边界。
- 单点：规范值、原始零基索引、正向终态、证据范围、点结论、主要诊断、权重/K/V/KV/已知虚拟文件字节、简化逻辑事件、相对源值的分项差额与最先发生变化的环节。对照基准永远是源值，不是邻接行。未运行点只保留标识和状态，不列入失败数。
- 资源池：总容量、reserved、其他所有者占用、有效压力、预算、需求、模拟账本提交、预算减需求与未检查原因。null 表示 Unknown；0 表示已知为零，实际未分配也是零。缺少附加存储/可靠文件尺寸不会被写作零需求。
- 不包含原始环境、虚拟文件正文、日志、Shell 历史、传输 ID、时间、宿主路径或自定义设备名。设备/所有者使用工作区内别名；自定义模型名用 custom-model，保留公开可比的结构数字；Markdown 表格和文本进行转义。
- 复现：打开原 .llmlab，再按报告摘要匹配型号组成、设备拓扑、规则与有效配置；若预留/临时故障不在源项目，先按字节和设备别名显式重建。报告不能恢复私有项目或活动分配。没有原项目时不能保证仅凭计划复现。

见 examples/phase4-redacted-summary.json（合成示例的少量字段）。报告没有 TTFT、TPOT、tokens/s 数字，也不把逻辑耗时解释为性能。Exact Metadata 与 Analytical Estimate 只在证据覆盖范围内成立。

Phase 5 保持本合同 v1 不变，新增独立的外部只读复核及摘要入口，见 [REPORT_COMPARISON.md](REPORT_COMPARISON.md)。摘要不能作为原报告导入。


## Phase 16

Reports v2 are written only with plan v2. Their baseline pins the four-engine version table entries and matches engine to resource rule and layout. Review recomputes byte evidence using the same framework arithmetic; changing rule, precision, version, or a recorded result is not accepted as evidence. Cross-rule reports remain incomparable under the existing policy; each source stays independently readable.

## Phase 17 扩展

报告 3 对专家参数及 MLA 两分量各自复算；传统 K/V 维持原有意思。缺项和未运行不会补造数值。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：报告版本 4

报告固定 S、规则和证据；复核重新运行有证据的虚拟候选并核对单点各分量、池预算和差额，不把缺失或单侧结果补 0。JSON 与 Markdown 共享判定和统计口径。

## Phase 19：必需证据与 Unknown

复核使用绑定的规则、候选与实际阶段判断哪些项必须存在。已知且已检查的池必须保留需求、预算、生效压力和差额；不得通过整体清空账单并把提交量置零来接受已知模拟结果。未运行、尚未到达检查阶段、缺少可靠存储依据或取消时保留各自的原有证据口径。此修正不变更报告格式，也不将调度实验写入既有报告。

## Phase 20：v4 有序证据及故障池

v4 必须保持模拟核心阶段的顺序；运行至资源检查或 ready 时须有完整序列，而不是靠删除阶段绕过必要的权重或 KV 证据。早停、未执行、取消及旧版记录保留各自的语义。GPU 不可用且基线存在对应设备的启用故障时，资源检查后的 GPU 预算为 0，有效压力为 Unknown（null）；需求、差值、其他资源和故障证据仍须相互吻合。未知存储不变为零需求。

### Phase 22：v4 事件语义

复核根据阶段校验可确认的证据类别。普通部署事件的逻辑目标与故障等事件的设备引用分别投影；合法主机 ID 即使与历史逻辑占位同名，也不会重写普通事件的目标。历史歧义报告只在所有已执行行的目标语义一致时归一。


## Phase 29 · v5 多卡报告

完整 JSON 保留脱敏计划投影、固定模型几何、虚拟设备角色与资源、故障、规范坐标、分项账本、额外/网格基线、紧凑双侧负载、状态、源内差异及精确组内排名。G0–G3 和 R1–R32 为报告角色别名；不含原设备名、虚拟路径、自定义模型原 ID、任意诊断自由文本。复核从规则和固定事实重建 Lab 和调度来源，逐卡重算、核对每项实际提交预期与状态，不能证明文件来源或实际物理设备。JSON 与 Markdown 同源，最大 1 MiB；超限拒绝而不截断。旧 v1–v4 保持原读法。
