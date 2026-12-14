import { GiB } from "./domain.ts";
import { type Action, Workspace } from "./workspace.ts";

/** A synthetic teaching workstation, not hardware detection. */
export function createReferenceWorkspace() {
  const space = new Workspace();
  function apply(action: Action) {
    const r = space.dispatch(action);
    if (!r.ok) throw new Error(r.message);
  }
  const base = { id: "fixture", source: "GUI" } as const;
  for (const [id, kind, capacityBytes] of [
    ["host", "host"],
    ["cpu", "cpu"],
    ["gpu", "gpu", 8 * GiB],
    ["ram", "ram", 16 * GiB],
    ["os", "os"],
    ["engine", "engine"],
    ["model", "model"],
  ] as const) {
    apply({
      ...base,
      type: "CREATE_DEVICE",
      device: { id, kind, capacityBytes, name: id, enabled: true },
    });
  }
  for (const target of ["cpu", "gpu", "ram", "os"]) {
    apply({
      ...base,
      type: "CONNECT_DEVICES",
      connection: { id: `has-${target}`, kind: "CONTAINS", from: "host", to: target },
    });
  }
  apply({
    ...base,
    type: "CONNECT_DEVICES",
    connection: { id: "runs-on", kind: "RUNS_ON", from: "engine", to: "os" },
  });
  apply({
    ...base,
    type: "CONNECT_DEVICES",
    connection: { id: "loads", kind: "LOADS", from: "engine", to: "model" },
  });
  apply({
    ...base,
    type: "CONFIGURE_VIRTUAL_OS",
    target: "os",
    platform: "windows",
    version: "11",
    hostname: "lab",
  });
  apply({ ...base, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "llama.cpp" });
  apply({
    ...base,
    source: "INTERNAL",
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      engineDeviceId: "engine",
      modelDeviceId: "model",
      engine: "llama.cpp",
      model: "gqa",
      context: 4096,
      parallel: 1,
      gpuLayers: 32,
      precision: "fp16",
    },
  });
  return space;
}
