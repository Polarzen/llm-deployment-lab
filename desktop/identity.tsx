import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { deviceLabels, deviceOptionLabels, modelOptions } from "../src/workspace-identity.ts";
import type { Device, WorkspaceSnapshot } from "../src/workspace.ts";

type Edge = WorkspaceSnapshot["connections"][number];
export function Identity({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  const [open, set] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const saved = useRef<{ parent: HTMLElement; top: number }>();
  useLayoutEffect(() => {
    if (!open && saved.current) {
      const { parent, top } = saved.current;
      parent.scrollTop = top;
      button.current?.focus({ preventScroll: true });
      button.current?.scrollIntoView({ block: "nearest" });
      saved.current = undefined;
    }
  }, [open]);
  return (
    <span className="identity">
      <button
        type="button"
        ref={button}
        aria-controls={id}
        aria-label={(open ? "收起身份 · " : "查看身份 · ") + title}
        aria-expanded={open}
        onClick={(e) => {
          const parent = e.currentTarget.closest<HTMLElement>(".panel");
          if (!open && parent) saved.current = { parent, top: parent.scrollTop };
          set(!open);
        }}
      >
        {open ? "收起身份" : "查看身份"}
      </button>
      <span className="identity-body" id={id} hidden={!open}>
        {open && children}
      </span>
    </span>
  );
}

export function full(device?: Device, id?: string) {
  return device
    ? device.kind + " · " + device.name + " · ID " + device.id + (device.enabled ? "" : " · 禁用")
    : "未确认设备 " + (id ?? "未挂载");
}
export function relation(edge: Edge, devices: Device[]) {
  return (
    <>
      {edge.kind} · 边 ID {edge.id}
      <br />从{" "}
      {full(
        devices.find((d) => d.id === edge.from),
        edge.from,
      )}
      <br />到{" "}
      {full(
        devices.find((d) => d.id === edge.to),
        edge.to,
      )}
    </>
  );
}
export function caption(labels: Map<string, string>, id: string) {
  return labels.get(id) ?? "未确认 · " + id;
}
export function Target({
  snapshot,
  candidates = snapshot.devices,
  name,
  title,
  initial,
  selected,
  onSelect,
}: {
  snapshot: WorkspaceSnapshot;
  candidates?: Device[];
  name: string;
  title: string;
  initial?: string;
  selected?: string;
  onSelect?: (value: string) => void;
}) {
  const [draft, set] = useState(initial || "");
  // Remember a default once candidates arrive. A removed ID stays unselected.
  const first = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!first.current && candidates.length) first.current = candidates[0].id;
  }, [candidates]);
  const id = (selected ?? draft) || first.current;
  const labels = deviceLabels(snapshot.devices);
  const optionLabels = deviceOptionLabels(snapshot.devices);
  const device = candidates.find((d) => d.id === id) || (!id ? candidates[0] : undefined);
  return (
    <div className="target">
      <label>
        {title}
        <select
          required
          name={name}
          aria-label={title}
          value={device?.id ?? ""}
          onChange={(e) => {
            set(e.target.value);
            onSelect?.(e.target.value);
          }}
        >
          {!device && <option value="">请选择{id ? "（原设备已移除）" : ""}</option>}
          {candidates.map((d) => (
            <option key={d.id} value={d.id}>
              {caption(optionLabels, d.id)}
            </option>
          ))}
        </select>
      </label>
      {device && (
        <>
          <small>{caption(labels, device.id)}</small>{" "}
          <Identity key={device.id} title={title + " " + caption(labels, device.id)}>
            {full(device)}
          </Identity>
        </>
      )}
    </div>
  );
}
export function Links({ snapshot }: { snapshot: WorkspaceSnapshot }) {
  const [id, set] = useState("");
  const first = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!first.current && snapshot.connections.length) first.current = snapshot.connections[0].id;
  }, [snapshot.connections]);
  const active = id || first.current;
  const edge = active ? snapshot.connections.find((e) => e.id === active) : snapshot.connections[0];
  const labels = deviceLabels(snapshot.devices);
  const describe = (e: Edge) =>
    e.kind + " · " + caption(labels, e.from) + " → " + caption(labels, e.to);
  return (
    <div>
      <select
        required
        name="linkId"
        aria-label="现有连接"
        value={edge?.id ?? ""}
        onChange={(e) => set(e.target.value)}
      >
        {!edge && <option value="">请选择连接</option>}
        {snapshot.connections.map((e) => (
          <option key={e.id} value={e.id}>
            {describe(e)}
          </option>
        ))}
      </select>
      {edge && (
        <>
          <div data-link={edge.id}>{describe(edge)}</div>
          <Identity key={edge.id} title={describe(edge)}>
            {relation(edge, snapshot.devices)}
          </Identity>
        </>
      )}
    </div>
  );
}
export function Metadata({
  initial,
  models,
}: {
  initial: string;
  models: Parameters<typeof modelOptions>[0];
}) {
  const [id, set] = useState(initial);
  const entries = modelOptions(models);
  const selected = entries.find((entry) => entry.id === id);
  return (
    <div>
      <label>
        模型（元数据）
        <select required name="model" value={id} onChange={(e) => set(e.target.value)}>
          {entries.map((m) => (
            <option value={m.id} key={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <small>B 表示十亿参数，账单 B 表示字节</small>
      {selected && (
        <>
          <div data-scale={id}>{selected.label}</div>
          <Identity key={id} title={selected.label}>
            原名 / ID {selected.id} · {selected.parameters.toLocaleString("en-US")} ·{" "}
            {selected.basis}
          </Identity>
        </>
      )}
    </div>
  );
}
