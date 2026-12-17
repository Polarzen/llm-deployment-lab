# 领域模型和边界

当前单机原型用值对象和会话承载下表中的最小语义。右栏给出扩展时的所有权，未实现的类型不建立占位类。

|概念|当前承载|工作区设计|
|---|---|---|
|Project → Workspace|进程中的单个实验|项目持有格式版本、规则版本、seed 和工作区。工作区按稳定 ID 保存节点、布局、边和活动实验|
|VirtualMachine → VirtualDevice|一个 HardwareProfile|主机拥有物理设备，模型和引擎是逻辑组件，服务绑定到主机与部署，不充当硬件|
|VirtualConnection|单机隐式关联|端点以 ID 和端口类型引用。只允许有效的包含、装载、服务和客户连接，禁止悬空引用|
|HardwareProfile|cpu、gpu、ram、vram、storage、os|CPUProfile 记录名称，GPUProfile 记录型号与显存，MemoryProfile 和 StorageProfile 记录容量。未知带宽、精度支持、可用空间保持空值|
|ModelProfile + QuantizationProfile|合成目录与 precision|结构和表示分开，量化元数据有来源和适用架构|
|EngineProfile + DeploymentConfig|解析子集与 Config|版本绑定语法，部署引用主机、模型、引擎，携带 context、parallel、gpuLayers 和权重精度|
|VirtualFileSystem|Lab.files|项目内文本，与宿主隔离|
|SimulationState、SimulationClock、SimulationEvent|Lab 的队列、逻辑序号和历史|每次运行独占时钟和队列，事件包含前后状态和诊断|
|ResourceAllocation、VirtualService、SimulationResult|两池需求、终态和事件|资源绑定服务，结果引用输入快照与规则。未运行真实进程|
|Diagnostic、Fault|校验异常和失败事件|诊断说明原因和影响。未来 Fault 是携带时间与目标的输入动作，进入同一队列|

## 生命周期与原子性

- 物理设备由主机创建、校验、挂接、使用、释放、移除。使用中删除须先停止受影响服务、释放分配并清除关联边，失败整体回滚。复制创建新 ID，不能复制运行中的资源所有权。
- 服务从未配置进入待验证、估算、检查，最终就绪或失败。仅成功占用，失败保留需求与缺口。修改配置和重启都释放旧分配，停止或删除不重复扣减。当前只有一个模拟服务。
- Config 是提交单位，更新某个嵌套字段时先复制硬件。模型目录不可改，错误不会提交半套引擎参数。读取 lab.config 即可取得可传给 reset(snapshot) 的独立快照。restart 保留已提交配置，reset() 返回本次会话的构造快照，两者都重建运行。虚拟文本不随模拟重置。

## 项目恢复协议（后续）

v1 保存 schemaVersion、rulesVersion、seed、workspace、config、模型快照及来源、虚拟文件和已执行动作序列。只存纯数据，不保存可执行对象。先在临时对象检查大小、类型、引用、单位和版本。已知旧版逐版迁移并复验，未知新版或缺规则拒绝替换当前实验。写入用户选择位置时先写同目录临时文件，再原子替换。恢复时按配置与动作重放到目标步并核对事件，避免直接信任持久化的分配余额。当前无随机过程，未来所有随机抽样须绑定显式种子与算法版本。

## Phase 13 · 部署诊断

一个场景持有一个 Workspace。会话内以该实例、完成序号、运行内事件序号标识现场证据。绑定由 resolveDeployment 依原顺序解析，记录设备 ID 和边 ID、类型、起终点。设备名称只作展示。删除或断开参与边会标记旧记录失效，同 ID 重建不能解除标记。历史只读，定位只使用现场事件与已确认绑定。故障 ID 独立于目标 ID，冲突时不给出定位。

## Phase 14 · 设备、规格与会话

`deviceLabels` 对整个场景按裁剪后的名称处理空白、大小写和兼容字符。冲突时前置 ID 末六位，末尾相同则以完整 ID 的稳定顺序加序号。序号分隔符不属于合法 ID 字符集。保留标签括号用于识别类似标记的用户名称。标签只用于渲染。控件 value、边、故障目标、ownerId、项目与动作始终使用完整键。快照保留当时的标签和绑定，将名称变化与身份中断分开。

`modelOptions` 维持目录顺序。参考项按目录 ID 保留标称 B，详情给出元素数和来源口径。合成和自定义选项以 parameters 除以十亿，微调布局以 base.baseParameters 计算。末位大写 B，近似值标约，原始整数可查。量化和训练计划不改基础规模。

界面短标识、展开状态、两个返回来源、视口和运行上下文都不写入工程。深色样式与本地辅助功能名称无新的持久化设置。

## Phase 15 · 可见标签和局部草稿

选择器按包含启禁状态的最终文本检查碰撞，短标记来自设备 ID；提交、选择与保存仍以原 ID 为准。微调草稿只属已有双方案会话，各侧共用布局、预算，保存原始文本。布局预检不改变项目、运行或所有者归属。


## Phase 16

Only four framework IDs can be deployment settings. Two extra catalog IDs exist only in read-only inspector state. Device OS registration describes a virtual entry, not installed host software. Time, topology identity, model IDs and tensor metadata do not change when browsing a candidate.

## Phase 17 扩展

注意力为传统与 MLA 两组互斥几何。专家参数分解与注意力独立。完整权重使用总参数；每 Token 活跃量是另一项证据。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。
