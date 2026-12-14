# Phase 4 acceptance checkpoint

## Baseline — 8afa294

PR #4 merged to main; its merge tree equals the Phase 3 branch tree. Both GitHub Actions jobs for the main merge passed. In the isolated Windows checkout, all five required pre-change npm commands exited 0: check (82 tests, 0 failures/skips), example, example:phase3, desktop:build, desktop:smoke. The real desktop smoke preserved Phase 3 evidence; Chromium logged cache warnings without failing. The owner's Chinese goal remains untouched in the previous worktree.

## Compatibility matrix before implementation

| Input | Read and reproduce | Preserve |
|---|---|---|
| Project v1 | Stopped A, historical FP16 configuration | No write-back, synthetic B or added trace |
| Experiment v2 | Stopped A/B and freeze, historical resource rule and optional v1 trace | No allocation restoration or rule upgrade |
| Experiment v3 | Scene-scoped resource rule and teaching data; replay each trace by its own rule | Historical A without resourceProfile stays historical; preserve original |
| Experiment plan v1 | Bind only to the loaded outer schema and requested scene, validate and preview | No paths, project opening, automatic run or edit |
| Experiment report v1 | Read-only exported evidence, independent version | Never an executable input or a project |

Sweep points will use isolated Workspace dispatch through the formal positive queue and ledger, retaining external reservations. Current A/B, revisions and traces stay unchanged. Existing project and trace schemas do not change.

## Findings on unchanged baseline

- R1: at context 4096, an outside owner reservation of 23 B named sim-weight-0 caused a ready calculation but a CONFLICT during RUN_SIMULATION. The original ledger and revision remained unchanged.
- R2: MHA with one layer/head/dimension/parameter and context 1,000,000,001 produces a valid no-trace roundtrip; the 22,089-byte trace-inclusive output was accepted on save, then rejected as Invalid trace number.

