# Phase 1: Reference workspace CLI

From the repository root on Windows with Node 24.16.0:

```powershell
node --permission --allow-fs-read=./src src/workspace-cli.ts
```

The preset represents an 8 GiB GPU and 16 GiB RAM. It does not inspect the host.

```text
simulate
service stop
config set context 8192
simulate
gpu set --vram 12GiB
simulate
service stop
exit
```

The initially ready deployment allocates 8,536,870,912 bytes. The 8,192-token case produces GPU_MEMORY_EXCEEDED with zero allocated bytes. Resizing the virtual GPU to 12 GiB makes that case ready and allocates 9,073,741,824 bytes. Stop clears only the simulation's owner allocations and permits configuration changes.

The new CLI uses the shared workspace dispatcher and synthetic model fixtures. It is not a real engine launcher or a replacement for Phase 0 commands. The merged Phase 1 desktop adds a graph UI, virtual engine command adapters, interactive stepping, and project persistence. See [the desktop guide](PHASE_1_DESKTOP.md).
