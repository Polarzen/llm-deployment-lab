# Resource estimates · Simulation

The simulator uses integer bytes. GiB is 2³⁰ bytes, while decimal GB is 10⁹. The event panel and resource evidence panel expose byte values; adding display units never changes the ledger.

## Evidence boundaries

- **Model metadata** describes geometry and parameter counts, with its recorded source. Built-in educational inputs are Synthetic. Imported metadata represents what the user supplied and does not certify a checkpoint.
- **Encoded tensor payload** requires a complete manifest and supported block layout. Headers and file alignment are separate. The Q4_0/Q8_0 exercise is a pure-number example; it does not change runtime weight or cache precision.
- **Container file bytes** are independent of runtime resident estimates. Only a known synthetic container rule is charged to virtual storage. Unknown real-file bytes cause no storage reservation and limit the meaning of a memory-only pass.
- **Runtime resident estimates** model uniform FP16 or ideal INT8 weights and full-window FP16 keys and values. Unknown: runtime workspace, allocator fragmentation, driver overhead, latency, throughput, and unsupported attention mechanisms. No calibration is claimed.

## E05 and E07 independent checks

For the synthetic 32-layer, 32-query-head models (head width 128), identical 4-billion-parameter FP16 weights give 8,000,000,000 B. At context 4096 and parallel 1, KV uses 2 × 32 × KV heads × 128 × 2 × 4096 B. The expected values for 32, 8 and 1 KV heads are 2,147,483,648 / 536,870,912 / 67,108,864 B. Parallel 2 doubles each KV size without changing the weights. These checks use the same Workspace and Lab as the desktop.

For the synthetic GQA case, a 16-of-32-layer split needs 4,268,435,456 B in each pool, compared against capacity minus independently configured reserves and unrelated allocations. The E07 fixture reserves 100 B in each pool and allocates another 23 GPU B and 37 RAM B to an unrelated virtual engine. Gross exact capacities are 4,268,435,579 B and 4,268,435,593 B respectively. Subtracting 1 B in both pools gives two failures without committing either new allocation. Stopping the run preserves the other owner's allocations.
