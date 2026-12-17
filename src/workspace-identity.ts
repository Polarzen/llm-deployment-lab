import type { ModelProfile } from "./domain.ts";
import { referenceModels } from "./model-registry.ts";
import type { Device } from "./workspace.ts";

const fold = (s: string) => s.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
function shorten(name: string, max: number) {
  const chars = Array.from(name.trim().replace(/\s+/gu, " "));
  if (chars.length <= max) return chars.join("");
  return `${chars.slice(0, max - 4).join("")}…${chars.slice(-3).join("")}`;
}
function groups(ids: string[], key: (id: string) => string) {
  const byKey = new Map<string, string[]>();
  for (const id of [...ids].sort()) {
    const k = fold(key(id));
    const group = byKey.get(k) ?? [];
    group.push(id);
    byKey.set(k, group);
  }
  return (id: string) => byKey.get(fold(key(id))) ?? [];
}

// The complete scene determines uniqueness. Never resolve a label back into an ID.
export function deviceLabels(devices: readonly Pick<Device, "id" | "name">[]) {
  const names = new Map(devices.map((d) => [d.id, shorten(d.name, 10)]));
  const ids = [...names.keys()];
  const similar = groups(ids, (id) => names.get(id) ?? id);
  const suffix = groups(ids, (id) => id.slice(-6));
  const result = new Map<string, string>();
  for (const [id, name] of names) {
    // Reserve the leading brackets for tags, including lookalike user names.
    const tag = similar(id).length > 1 || fold(name).startsWith("[") || !name;
    const peers = suffix(id);
    const n = peers.length > 1 ? `#${peers.indexOf(id) + 1}` : "";
    result.set(id, (tag ? `[${id.slice(-6)}${n}] ` : "") + name);
  }
  return result;
}

// Include the rendered status suffix before checking normalized option captions.
export function deviceOptionLabels(devices: readonly Pick<Device, "id" | "name" | "enabled">[]) {
  const captions = new Map(
    devices.map((d) => [d.id, shorten(d.name, 10) + (d.enabled ? "" : "（禁用）")]),
  );
  const ids = [...captions.keys()];
  const similar = groups(ids, (id) => captions.get(id) ?? id);
  const suffix = groups(ids, (id) => id.slice(-6));
  const distinguish = (id: string) => {
    const peers = suffix(id);
    if (peers.length === 1) return id.slice(-6);
    let n = 1;
    while (
      n < id.length &&
      peers.some((peer) => peer !== id && peer.slice(0, n) === id.slice(0, n))
    )
      n++;
    return id.slice(0, n) + "·" + id.slice(-6);
  };
  return new Map(
    [...captions].map(([id, name]) => [
      id,
      similar(id).length > 1 || fold(name).startsWith("[") || !name
        ? "[" + distinguish(id) + "] " + name
        : name,
    ]),
  );
}

export function parameterScale(parameters: number) {
  const billions = parameters / 1e9;
  const rounded = Number(billions.toPrecision(3));
  return (
    (rounded === billions ? "" : "约 ") +
    rounded.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 12 }) +
    "B"
  );
}

const synthetic = new Map([
  ["dense", "Dense"],
  ["gqa", "GQA"],
  ["synthetic-mqa", "MQA"],
  ["lab:moe-gqa-4b", "MoE GQA"],
  ["lab:moe-mla-4b", "MoE MLA"],
]);
export function modelOptions(models: readonly Pick<ModelProfile, "id" | "parameters">[]) {
  const entries = models.map(({ id, parameters }) => {
    const ref = referenceModels.find((r) => r.id === id);
    const type = synthetic.get(id);
    const plain = id.replace(/\d+(?:\.\d+)?b(?=$|[\s.·_-])/gi, "").replace(/[\s.·_-]+$/u, "");
    const label = ref
      ? id.replace(/^q/, "Q").replace(/b$/, "B")
      : (type ? `合成 ${type}` : shorten(plain || "自定义", 11)) +
        " · " +
        parameterScale(parameters);
    return {
      id,
      parameters,
      label,
      basis: ref?.parameterBasis ?? (type ? "合成参数计数" : "登记参数计数"),
    };
  });
  const names = new Map(entries.map((e) => [e.id, e.label]));
  const similar = groups([...names.keys()], (id) => names.get(id) ?? id);
  return entries.map((entry) => {
    const peers = similar(entry.id);
    return peers.length === 1
      ? entry
      : { ...entry, label: `[${peers.indexOf(entry.id) + 1}] ${entry.label}` };
  });
}
