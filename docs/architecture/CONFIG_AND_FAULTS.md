# Phase 2 configuration and virtual faults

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
