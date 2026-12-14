# Phase 2 baseline

The accepted main baseline is `13cf0f54246bdd13baab6b7d1ca452d20e3f90d2`, the merge of [Phase 1 PR #2](https://github.com/Polarzen/llm-deployment-lab/pull/2). Its final fix rejected unsupported attempts to attach multiple enabled storage devices. [Windows and Ubuntu CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49263300343) passed.

The separate Windows worktree passed the locked dependency install with lifecycle scripts disabled, 40 baseline tests, the Phase 0 CLI examples, and the baseline desktop bundle build before the Phase 2 changes. The preserved `examples/phase1-reference-v1.llmlab` came from the original Phase 1 Windows desktop smoke on the accepted branch; it has only synthetic/local lab data and no machine paths, model files or active allocation. Its source SHA-256 was `15183db011a51984a0ef7613cdbd35044dab651bda9b8ea24f328ea14d69e7e4`. The baseline desktop smoke passed on the Phase 1 worktree and in CI; setup in the new worktree was handled separately because the first runtime download failed.

Phase 2 resource work distinguishes tensor payload, container file size and resident memory. See [the arithmetic and pinned sources](research/RESOURCE_EVIDENCE.md). Fault injection, A/B comparison, trace verification and the Phase 2 end-to-end acceptance matrix are not yet complete.
