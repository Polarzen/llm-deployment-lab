# GOAL · Phase 2: Calibration and richer offline experiments

## Baseline and scope

Begin only after the owner approves the Phase 1 PR. From its accepted main commit, run the Windows desktop smoke and core checks unchanged. Keep a single simulated host and the existing offline Windows teaching app operational. Do not download weights or invoke any real model, trainer, engine service, shell, driver installer, or network listener.

## Deliverables

1. Separate model configuration facts, estimated resident memory, and packed file size. Add versioned evidence for selected quantization layouts and report ranges or Unknown when data is missing. Add focused tests for MHA, GQA, MQA, offload and reserved pools. Do not publish a fake throughput, latency, or backend compatibility result.
2. Add typed profiles and version-pinned argument rules for the supported simulator modes of llama.cpp and Ollama. Display unsupported and unmodeled flags distinctly. Keep imported metadata and environment variables inert; if a given backend is not validated, show Unknown or Unsupported.
3. Improve timelines and diagnostics: explain pool deficits, why an estimate changed, and one controlled recovery action. Add synthetic failure injection that cannot call the host. Keep virtual endpoints in-memory.
4. Make project export stable and explicit about migration. Add optional versioned event trace replay while preserving the ability to load a Phase 1 project stopped. Reject malformed, oversized or incompatible imports before replacing workspace state.
5. Add side-by-side scenario comparison, with runnable reference exercises and no required internet access after developer setup. Prioritize correctness before adding multi-GPU or advanced model architecture simulation.

## Acceptance

Use the Windows desktop workflow and locked toolchain. Validate current estimates with independent, versioned arithmetic fixtures and safe synthetic cases. Tests must cover project migration, isolation, engine argument rejection, and deterministic replay. Submit source, test summary, guide, screenshots, and CI in a separate PR. No automatic merge or Release. Record missing capabilities separately from estimates.
