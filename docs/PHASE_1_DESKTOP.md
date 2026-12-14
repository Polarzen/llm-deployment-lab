# Phase 1 delivery · Windows Simulation

## Run from the repository

Use Node 24.16 and Windows x64. Install the locked npm packages without lifecycle scripts, then fetch only the pinned Electron desktop runtime with its npm-provided checksum table. These are development tools, not model artifacts.

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
npm.cmd run desktop:build
npm.cmd run desktop
```

After this one-time setup the application uses only bundled local assets. It does not require an inference engine, CUDA, model weights, or a local inference port. The separate interactive command-line entry remains available:

```powershell
node --permission --allow-fs-read=./src src/workspace-cli.ts
```

## Exercises

1. Open the reference workspace and press Run. The virtual 8 GiB GPU can fit the 4,096-context synthetic configuration; inspect the terminal event and ledger.
2. Stop, change context to 8,192, apply, and Run. Check GPU_MEMORY_EXCEEDED and zero allocated bytes. Change virtual GPU capacity to 12 GiB to recover.
3. Open the same experiment; send a configuration change in the integrated Shell and check the form. Apply a form edit before running. Step, pause, resume, and reset. The deterministic tests compare separate-step and continuous traces.
4. Save as .llmlab and open it again. Layout, virtual files, and configurations persist; allocations and in-flight state intentionally do not. Test that a foreign host command, a drive path, UNC, and traversal are rejected.

## Tested scope

The simulations count bytes under explicit analytical assumptions. Reported tensor counts and configuration geometry for the Qwen models are pinned in the catalog; this isn't a throughput benchmark or an engine compatibility guarantee. The basic engine-style CLI handles a limited synthetic configuration profile and refuses unmodeled flags, host commands, and model downloads.

The Windows Electron smoke opens a real window, confirms a sandboxed isolated renderer, exercises a ready run and a VRAM failure, round-trips the project through the narrow native-IPC file API (dialog selections are test doubles), checks Shell-to-form synchronization, and captures the visible window. Non-Windows desktop execution and a Windows installer are not claimed. Narrow or advanced backends and packed quantization are not certified.

```powershell
npm.cmd run check
npm.cmd run desktop:build
npm.cmd run desktop:smoke
```

See [the approved scope](roadmap/PHASE_1_GOAL.md), [Phase 0 baseline](PHASE_0_FINAL_REPORT.md), and [third-party notices](../THIRD_PARTY.md).

## Engine command references

The simulator maps only integer `-ngl` and `-c` plus a virtual `-m` name against the [llama.cpp v1.1.1 server reference](https://github.com/ggml-org/llama.cpp/blob/v1.1.1/tools/server/README.md). It deliberately supports one slot for this adapter and reports parallel and batch options as unmodeled. The [Ollama v0.40.22 command source](https://github.com/ollama/ollama/blob/v0.40.22/cmd/cmd.go) verifies the command names; simulation handles the model-only form with its own explicit context and concurrency. No upstream command is executed. Custom model metadata can be pasted into the GUI or read from an in-project virtual JSON file. The source-only checks are not live engine tests.
