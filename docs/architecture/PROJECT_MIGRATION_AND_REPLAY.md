# Project migration and A/B isolation

A `.llmlab` file is input, not a running process. The Windows desktop opens project schema v1–v4 using the existing local file dialog and strict 1 MiB UTF-8 cap. The JSON scanner rejects duplicate members and excessive nesting. Documents open into a staged, isolated workspace. If any field, rule reference, fault, layout entry, or virtual resource is invalid, the current project is not replaced.

| Schema | Behavior |
| --- | --- |
| 1 | Phase 1 input. Opens as an editable, stopped A with the original deployment, topology, virtual files, and layout. The preserved example is not rewritten. |
| 2 | Saves the A layout and all stopped workspace settings, optional independent B, selected scenario, virtual fault plans and pinned rules. Supports stable re-encoding if inputs are unchanged. No runtime state, events, or allocations are restored. |

Create B from stopped A. A's input dispatcher then rejects configuration and topology mutations; explicit run, pause, resume, step, and stop still work. B is constructed with independent copies of the inputs, positions, and fault plan. Switching is blocked while the active scene is running or paused. To recreate B from A, stop both scenes and confirm replacement in the desktop. Comparison reads events and results from each scene; missing or unobserved values are Unknown.

For the first exercise, open the v1 fixture, set context to 4096, then freeze A and create B. Run A at 8 GiB. Switch to B, set only context to 8192 and run. In the comparison panel preview raising B's virtual GPU to 12 GiB, confirm, and run again. A stays at 4096 and 8 GiB. Stop B to release its allocations. Save as a new file, then reopen and confirm both are stopped.

## Optional trace and explicit replay

In a scene, run or step the simulation, optionally pause and resume, and stop it. Check “保存时附带轨迹” before choosing “保存 / 另存为” to include that scene's latest recorded run (and any recorded run for the other scene). Leave it unchecked to export inputs only. Ordinary open restores stopped inputs and does not apply any historical allocations or events. The timeline button “隔离重放轨迹” explicitly verifies the latest trace of the selected scene without writing to either A or B.

Trace version 1 records the pinned simulator/config/fault/engine rules, stopped virtual topology and effective settings, model metadata, pre-run reservations, fault plan, logical actions and checkpoints, and the observed event sequence and ledger. No random process or seed is used. Replaying recomputes each action through Workspace and the Lab scheduler. It reports the first divergent checkpoint or event field, followed by ledger and terminal outcome checks. Wall-clock presentation, transport IDs and origins of replayed actions, and allocation presentation source are excluded. Event source, sequence and diagnostic details are compared. Stop/Reset retains historical evidence immediately before clearing events and releasing runtime allocations; the post-stop idle state and zero logical event count are checked separately. The trace does not duplicate the virtual file bodies or layout; those remain scene inputs in the project.

A project including traces remains within 1 MiB, with the same depth and duplicate-key protection. Each trace has at most 64 actions, 64 expected events, eight faults and 96 pre-run reservations. Excess is reported rather than silently cropped. Unknown versions or malformed structure fail during staged open. Altered legacy evidence remains inert and reports the first mismatch on explicit verification. Phase 16 trace v3 also recomputes during staged open; mismatch rejects the enclosing input without replacing the active project.

The Windows E11 smoke substitutes only file dialog selections, while exercising real IPC, files, validation and rendering. It steps, pauses, resumes, saves with a trace, reopens stopped, verifies successfully, and changes event 2’s diagnostic rule in a separate fixture to assert exact first-difference reporting.

## Phase 3 compatibility

| Envelope | Resource behavior | Trace |
| --- | --- | --- |
| Project schema v1 | Historical FP16 K/V; no editable resource profile | No trace |
| Experiment schema v2 | Historical `phase2-resource-v1` | Only `offline-trace/1`, unchanged |
| Experiment schema v3 | Per-scene optional `phase3-resource-v1` profile; an omitted profile preserves Phase 2 | Historical trace v1 remains replayable; trace v2 has its own explicit resource profile |

The nested stopped workspace is still a bounded v1 input and rejects new fields. The v3 envelope carries the exact resource profile separately. A trace v2 independently embeds the profile that generated it, rather than borrowing the current A/B settings. Import never restores allocations or launches the queue. Trace replay seeds the independent workspace, explicitly runs bounded recorded actions, and identifies the first difference. A Phase 3 profile can be used only with supported geometry and is not a real backend capability statement.

## Phase 3 兼容矩阵

| 项目 | 轨迹 | 读取后 |
|---|---|---|
| schema v1 | 无 | 单场景，历史规则，停止 |
| schema v2 | 无 / trace v1 | 旧规则，保留 A/B 冻结、配置及故障；显式重放 |
| schema v3 | 无 / trace v1 或 v2 | 每场景选用旧/新规则；教学输入可保存，证据复算 |
| 未知或不匹配的格式 | 任意 | 验证拒绝后保持当前场景 |

只有实际引入新规则、教学清单或 trace v2 才写 schema v3。每个 v3 场景保留严格的停止型内嵌 v1，不把 Phase 3 字段混入旧解析器。旧轨迹仍使用 v1 的事件/诊断形状。v2 轨迹固定运行选用的规则和 K/V 来源，独立复算后逐路径报告首个差异。保存不恢复活动账本、在途事件或进程。

## Phase 4: independent files and trace write protection

Project v1 and experiment v2/v3 are unchanged. The opened outer schema is remembered outside persisted project data for plan binding. Plan v1 and report v1 are separate formats. A new or re-saved project displays the version used for subsequent plan binding. Exports containing traces are read by the same project decoder before saving. An unsupported trace produces an explicit error and leaves existing files untouched; saving without the trace remains an explicit choice. IDs originating from non-colliding historical allocations remain stable.

## Phase 13 · 部署诊断

该阶段不新增文件字段。会话摘要保存在 Workspace 私有字段，snapshot、lastRun 与输入序列化契约不变。保存后仍可查看现场摘要，重新打开只恢复项目输入和可选轨迹。复制 B、实验候选、轨迹验证各自持有独立工作区。A/B 切换保留原场景实例，冻结规则继续由 dispatch 强制执行。


## Phase 16

Project v4 reuses the stopped v1-shaped workspace payload. It is required by a vLLM or SGLang deployment or a v3 trace, including only B. Legacy v1–v3 projects and v1–v2 traces cannot carry the new deployment or command. New rule metadata fixes all four executable references and both Phase 16 resource rule IDs. A trace v3 stores a nullable explicit K/V resource profile; null means historical implicit FP16 and does not change the engine-specific formula. Project drafts/reference samples and runtime allocations do not persist.

## Phase 17 扩展

项目 5 / 轨迹 4 固定扩展语义和架构规则。A/B、未部署已登记模型、故障和保存的轨迹共同决定项目版本。重放由输入复算，不接管当前工作区。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：项目 6、轨迹 5

项目 1–5、轨迹 1–4 保留原读写与严格字段。正式正 S、被保存的场景或正 S 轨迹需要项目 6；使用共享的轨迹采用版本 5，固定共享规则与框架、模型引用。只在全部保存内容无需共享语义时降回原格式。打开时无运行分配，隔离重放按输入重算。

## Phase 26 · 工程 v7 外层

|记录|工程外层|场景基础格式|批量计划与轨迹|
|---|---|---|---|
|无|原有写出规则 v2–v6|与外层一致|不变|
|1–8 条|v7，`scheduling.version = 1`|由 `baseSchemaVersion` 声明 v2–v6|计划按基础版本选择；v6 对应计划 v4。轨迹沿用基础场景格式，可明确省略|

v1 旧工程仍可导入；保存时按原有规则选取新版。v7 严格按字段读取，内嵌记录引用 A 或已存在的 B，名字最多 64 个 Unicode 码点，文件整体上限 1,048,576 UTF-8 字节、JSON 深度上限 20。移除全部记录后另存会回到基础写出规则，不改写已另存的原件。打开发现结构问题时原工作区保留。v7 不向旧客户端兼容，保留旧文件请使用另存为。

Phase 27 候选：[有序虚拟 GPU 分片](MULTI_GPU_SHARDING.md)复用既有模型成本，按稳定设备 ID 独立核对；多卡不是实际框架支持或硬件性能承诺。
