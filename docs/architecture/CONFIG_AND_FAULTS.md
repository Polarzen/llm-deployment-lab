# Phase 2 configuration and virtual faults

## Effective configuration sources

The same Workspace validation commits form values, restricted Shell values and staged drafts. Every effective field retains its original input, normalized value, source location, applicable simulator rule, engine reference and reason for adoption. Form fields are explicit; a Shell patch or draft only replaces the origin of fields it specifies. Later edits to a draft do not retroactively change what was applied. V1 projects only provide effective settings, so their historical input source is labeled unknown.

Schema v2 saves the per-scene effective origins separately from draft files. Staged import checks the supported rule, engine reference, recognized field sequence, inert virtual location and normalization against the stopped settings. A mismatch rejects the open without replacing the current project. No saved source record or draft can start a run.

## Logical stages

`offline-faults/1` supports at most eight fault entries. Targets are existing virtual devices with matching kinds; a target cannot be deleted until its fault entries are removed. An enabled entry applies once per simulation run at its declared kind's stage. At the same stage IDs sort in ASCII order, not insertion order. Subsequent steps use that applied state until reset or stop. Disabling or removing an entry affects the next run.

- **Engine conflict:** applies at config validation and compares the requested reference version with the pinned profile; mismatch halts before model resolution.
- **Missing metadata:** applies at model resolution and validates a temporary metadata view with selected required fields absent. It never writes to the catalog.
- **GPU unavailable:** sets placement availability to false before a GPU capacity check. A CPU-only plan remains independent.
- **VRAM/RAM pressure:** applies before capacity checks and reduces only the matching effective virtual budget, never physical memory or workspace capacity. Pressure beyond the remaining budget leaves zero available bytes. Normal demand and all-or-nothing allocation still apply.

The fault event identifies its target, parameters, firing stage and clearing condition. The following resource or validation event reports the actual resulting condition. The repair preview runs the same simulation with the selected fault disabled on a private copy; it changes no state. Confirming disables only that fault against the preview revision. Rerunning is a separate action. Other faults can still prevent recovery. The legacy v1 encoder rejects a nonempty fault plan rather than dropping it. The desktop now saves schema v2, preserving each scenario's plan without restoring a running service.

## Example

In the desktop, open **故障实验 · Simulation** on the reference workspace. Find the virtual GPU, add **显存压力** with ID `pressure` and 67,108,864 bytes, and run. The baseline 8 GiB GPU has 8,589,934,592 bytes of configured capacity. After the virtual pressure, it has 8,522,825,728 available. The selected deployment needs 8,536,870,912, a deficit of 14,045,184. Preview disabling the fault, confirm, then run again. Stop explicitly to release allocations.

Equivalent actions in the **virtual** Deployment Shell:

```text
fault add vram-pressure pressure gpu 67108864
simulate
fault preview-disable pressure
fault apply-disable pressure
simulate
service stop
fault remove pressure
```

## Phase 3 选择与应用

资源规则作为单独的 ResourceProfile（rule、kvLayout、source、虚拟位置）。GUI 和 Shell 的布局选择只预览；严格 JSON 通过 config diff 显示 before/after 及来源。确认使用 scene 身份、revision、冻结/活动状态校验，并与普通配置原子提交。申请容量也先查询再确认，失败保持原状，不隐式启动。GUI、Shell、JSON 不改 Phase 2 权重 precision 语义。新面板读取同一队列的事件。


## Phase 16

JSON and Shell accept vllm/sglang plus the original IDs. JSON optionally pins the exact current engine version; this remains distinct from the cache rule ID. The selected engine version is passed to existing version-conflict faults. Missing software is resolved at the linked OS before run, not by mutating the topology.

## Phase 17 扩展

受限虚拟 JSON 按已登记 ID 应用。缺少 kvLatentDim / ropeKeyDim 只可在含相应几何的模型触发；切换时保留但注明不适用的故障。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：配置与故障

`sharedPrefixTokens` 可省略或显式写 0；增量 JSON 省略表示保留。GUI、虚拟 JSON、Shell 共用同一约束，冲突不截短，待应用回代与当前 revision/场景绑定。故障、外部占用和预留只计一次；设备不可用时 GPU 的有效预算为 0，已可独立推导的 RAM 需求仍核对。
