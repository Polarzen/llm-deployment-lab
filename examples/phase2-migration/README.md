# Original Phase 2 migration inputs · Simulation

These private-data-free examples were exported by the original Phase 2 codec at
`98122f0e154e2e2b243ffe1627095dbb762ab1df` (tree identical to PR #3 head
`eecd7965ca84d54a24da8aec1cabe78d6e3d1386`). The input is the unchanged
[Phase 1 v1 example](../phase1-reference-v1.llmlab). They are fixed historical
evidence; do not regenerate them from Phase 3 code.

| Export | Original operations and expected data |
| --- | --- |
| `single-v2.llmlab` | Set context to 4096 and write the virtual file `/config/migration.txt` with text `baseline`; export an idle single scene. |
| `frozen-ab-v2.llmlab` | Freeze A and copy B, change only B's virtual file text to `candidate`, then add B's virtual GPU pressure of 67,108,864 B; export without a trace. B is selected. |
| `traced-ab-v2.llmlab` | Run both scenes, stop both, then export with optional traces. A records ready with 8,536,870,912 B allocated; B records GPU_MEMORY_EXCEEDED, 14,045,184 B short, with zero new allocation. Opening both scenes must be idle with no live allocations. |

A's trace records CONFIG_VALIDATED, MODEL_METADATA_RESOLVED,
WEIGHTS_MEMORY_ESTIMATED, KV_CACHE_ESTIMATED, RESOURCE_CHECK_COMPLETED and
SIMULATED_SERVICE_READY. B records the same first four events, then FAULT_APPLIED,
RESOURCE_CHECK_COMPLETED and GPU_MEMORY_EXCEEDED. Both traces were replayed
successfully in isolated Phase 2 workspaces before the files were saved.

SHA-256 (UTF-8 originals):

- single-v2.llmlab: d1a176570cba873512520f1ecb5e1e08bfc9b7c924bcbb55647b3e2075a60c0c
- frozen-ab-v2.llmlab: ad76b528c6b947f752908178586e4fa96e3970928e1798b75d0bdb14f2cf3f79
- traced-ab-v2.llmlab: 110057be87e8ec4c04fb87ffc6f6d32302574c1d2ed6a73a4e98e0a8fd97ebec
