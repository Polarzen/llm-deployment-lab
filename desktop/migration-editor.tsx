import React, { useCallback, useLayoutEffect, useState } from "react";
import { newClusterNode, type EditableNode } from "../src/cluster-setup.ts";
import { replicaWeight } from "../src/expert-replication.ts";
import { captureExpert } from "../src/expert-source.ts";
import type { MigrationDriver, MigrationFault, MigrationSource } from "../src/expert-migration-types.ts";
import type { RebalanceSource } from "../src/expert-rebalance-types.ts";
import type { Action, Device, ResourceKind } from "../src/workspace.ts";
import { DraftInput, IntegerInput, RebalanceEditor } from "./rebalance-editor.tsx";

export type MigrationConfig = { nodes: EditableNode[]; source: MigrationSource };

const driverLabels: Record<MigrationDriver, string> = {
  periodic: "固定周期", threshold: "失衡阈值", guarded: "阈值与冷却保护",
};
const costs = [
  { key: "packet", label: "包上限 p（B）", min: 1, max: 4194304 },
  { key: "commit", label: "提交 σ（步）", min: 0, max: 4096 },
  { key: "rollback", label: "恢复收尾 ρ（步）", min: 0, max: 4096 },
  { key: "horizon", label: "预计持续 h（批）", min: 0, max: 32 },
] as const;

function boundaryText(sequence: string[], boundary: number) {
  return boundary < sequence.length
    ? `第 ${boundary} 批 ${sequence[boundary - 1]} → 第 ${boundary + 1} 批 ${sequence[boundary]}`
    : "边界不存在";
}

function stepIssue(raw: string, limit: bigint) {
  return /^(0|[1-9][0-9]*)$/.test(raw) && raw.length <= String(limit).length && BigInt(raw) <= limit
    ? "" : `请输入 0–${limit} 的规范十进制步号`;
}

export function MigrationEditor({ value, onChange, onEditing, disabled }: {
  value: MigrationConfig;
  onChange: (next: MigrationConfig) => void;
  onEditing: (blocked: boolean) => void;
  disabled: boolean;
}) {
  const { nodes, source } = value;
  const { flow, faults } = source;
  const { sequence } = flow;
  const boundaryLimit = sequence.length - 1;
  const stepLimit = 64n * 65n * replicaWeight(flow.base.source);
  const [flowEditing, setFlowEditing] = useState(false);
  const [pending, setPending] = useState(new Set<string>());
  const [reset, setReset] = useState(0);
  const orphan = faults.some(fault => fault.boundary > boundaryLimit);
  const invalidStep = faults.some(fault => stepIssue(fault.forward, stepLimit) ||
    (fault.recovery !== undefined && stepIssue(fault.recovery, stepLimit)));
  const blocked = flowEditing || pending.size > 0 || orphan || invalidStep;
  useLayoutEffect(() => onEditing(blocked), [blocked, onEditing]);

  const mark = useCallback((id: string, invalid: boolean) => {
    setPending(old => {
      if (old.has(id) === invalid) return old;
      const next = new Set(old);
      if (invalid) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  function edit(patch: Partial<MigrationSource>) {
    onChange({ nodes, source: { ...source, ...patch } });
  }
  function editFault(boundary: number, value: MigrationFault) {
    const updated = faults.map(fault => fault.boundary === boundary ? value : fault);
    updated.sort((a, b) => a.boundary - b.boundary);
    edit({ faults: updated });
  }
  function sequenceImpacts(next: string[]) {
    return faults.flatMap(({ boundary }) => {
      const before = boundaryText(sequence, boundary);
      const after = boundaryText(next, boundary);
      if (before === after) return [];
      return [`中断脚本边界 ${boundary} 保持原号 · ${before} → ${after}。` +
        (boundary >= next.length ? "请修复或撤销后再运行。" : "")];
    });
  }

  return <div className="rb-editor" data-testid="wm-editor-form">
    <fieldset disabled={disabled} className="rb-controls">
      <legend className="rb-heading">迁移决策、成本与中断脚本</legend>
      <details className="rb-section" open>
        <summary>迁移参数</summary>
        <div className="rb-fields" key={reset}>
          <label className="rb-field">策略驱动
            <select data-testid="wm-driver" value={source.driver}
              onChange={event => edit({ driver: event.currentTarget.value as MigrationDriver })}>
              {Object.entries(driverLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {costs.map(({ key, label, min, max }) => <IntegerInput key={key} id={key === "packet" ? "wm-packet-limit" : `wm-${key}`}
            label={label} min={min} max={max} mark={mark} value={source[key]}
            save={next => edit({ [key]: next })} />)}
        </div>
        <p>{source.horizon === 0 ? "成本门槛关闭。比较中仍显示预计回本批数。" : "预计节省须严格大于计划停机步数。"}</p>
        {pending.size > 0 && <button type="button" data-testid="wm-fields-revert" onClick={() => setReset(value => value + 1)}>
          恢复未提交的迁移字段
        </button>}
      </details>
      <details className="rb-section" open>
        <summary>边界中断脚本 ({faults.length})</summary>
        <p>脚本按边界编号绑定。前向和恢复分别从该阶段局部步 0 计时。超过实际阶段结束步时，事件未命中。</p>
        {orphan && <p className="rb-error" role="alert" data-testid="wm-script-error">
          中断脚本引用了不存在的边界。请重选边界号、删除该脚本或恢复批次。
        </p>}
        <button type="button" data-testid="wm-fault-add" disabled={faults.length >= boundaryLimit}
          onClick={() => {
            const used = new Set(faults.map(fault => fault.boundary));
            const boundary = sequence.findIndex((_, index) => index < boundaryLimit && !used.has(index + 1)) + 1;
            if (boundary) edit({ faults: [...faults, { boundary, forward: "0" }].sort((a, b) => a.boundary - b.boundary) });
          }}>添加中断脚本</button>
        <div className="wm-faults" key={reset}>
          {faults.map(({ boundary, forward, recovery }) =>
            <div className="rb-fields wm-fault" data-testid={`wm-fault-${boundary}`} key={boundary}>
              <label className="rb-field">边界
                <select value={boundary} data-testid={`wm-fault-boundary-${boundary}`}
                  aria-invalid={boundary > boundaryLimit}
                  onChange={event => editFault(boundary, { boundary: Number(event.currentTarget.value), forward,
                    ...(recovery === undefined ? {} : { recovery }) })}>
                  {boundary > boundaryLimit && <option value={boundary}>边界 {boundary} 不存在</option>}
                  {sequence.slice(0, -1).map((_, index) => {
                    const number = index + 1;
                    return <option key={number} value={number}
                      disabled={boundary !== number && faults.some(fault => fault.boundary === number)}>
                      {number} · {boundaryText(sequence, number)}
                    </option>;
                  })}
                </select>
              </label>
              <DraftInput id={`wm-fault-forward-${boundary}`} label="前向局部步" numeric
                value={forward} check={raw => stepIssue(raw, stepLimit)} mark={mark}
                save={next => editFault(boundary, { boundary, forward: next,
                  ...(recovery === undefined ? {} : { recovery }) })} />
              <DraftInput id={`wm-fault-recovery-${boundary}`} label="恢复局部步（可空）" numeric
                value={recovery ?? ""} check={raw => raw === "" ? "" : stepIssue(raw, stepLimit)} mark={mark}
                save={next => editFault(boundary, { boundary, forward, ...(next ? { recovery: next } : {}) })} />
              <button type="button" data-testid={`wm-fault-remove-${boundary}`}
                onClick={() => edit({ faults: faults.filter(fault => fault.boundary !== boundary) })}>删除边界 {boundary} 脚本</button>
            </div>)}
        </div>
      </details>
    </fieldset>
    <p>每个专家的主份在比较开始时锁定。迁移只搬运额外份。</p>
    <RebalanceEditor value={{ nodes, source: flow }} disabled={disabled} onEditing={setFlowEditing}
      onChange={next => onChange({ nodes: next.nodes, source: { ...source, flow: next.source } })}
      sequenceImpacts={sequenceImpacts} />
  </div>;
}

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source" | "expectedRevision"> : never;
const computeAllocations: ResourceKind[] = ["MODEL_WEIGHTS", "KV_CACHE", "ACTIVATION_BUFFER", "RUNTIME_OVERHEAD"];

// Archived comparisons preserve physical facts and bindings, without the original editor-only devices.
export function migrationNodesFromHistory(flow: RebalanceSource) {
  const source = flow.base.source;
  const { settings } = source;
  const nodes = settings.bindings.map(({ node: id, engineDeviceId, modelDeviceId }) => {
    const facts = source.nodes.find(item => item.node === id);
    if (!facts) throw Error(`历史物理配置缺少节点 ${id}。`);
    const node = newClusterNode(id, id);
    function send(input: Input) {
      const result = node.workspace.dispatch({ ...input, id: "migration-history", source: "PROJECT_LOAD" });
      if (!result.ok) throw Error(`${id} · ${result.message}`);
    }

    const owners = [...new Set(facts.pools.flatMap(pool => pool.owners.map(owner => owner.ownerId)))];
    const used = new Set([engineDeviceId, modelDeviceId, ...owners, ...facts.pools.map(pool => pool.id)]);
    function placeholder(kind: "host" | "cpu" | "os") {
      let id = kind.toString();
      while (used.has(id)) id += "-new";
      used.add(id);
      return id;
    }
    const host = placeholder("host");
    const cpu = placeholder("cpu");
    const os = placeholder("os");
    function device(id: string, kind: Device["kind"], patch: Partial<Device> = {}) {
      send({ type: "CREATE_DEVICE", device: { id, name: id, kind, enabled: true, ...patch } });
    }
    let edge = 0;
    function connect(kind: "CONTAINS" | "LOADS" | "RUNS_ON", from: string, to: string) {
      send({ type: "CONNECT_DEVICES", connection: { id: `edge-${++edge}`, kind, from, to } });
    }
    device(host, "host");
    device(cpu, "cpu");
    device(os, "os");
    device(engineDeviceId, "engine");
    device(modelDeviceId, "model");
    for (const owner of owners) device(owner, "endpoint");
    for (const pool of facts.pools) device(pool.id, pool.kind, {
      capacityBytes: pool.capacity, reservedBytes: pool.reserved, enabled: !facts.disabled.includes(pool.id),
    });
    for (const target of [cpu, os, ...facts.pools.map(pool => pool.id)]) connect("CONTAINS", host, target);
    connect("RUNS_ON", engineDeviceId, os);
    connect("LOADS", engineDeviceId, modelDeviceId);
    send({ type: "CONFIGURE_VIRTUAL_OS", target: os, platform: "linux", version: "virtual", hostname: "virtual-node" });
    send({ type: "INSTALL_VIRTUAL_SOFTWARE", target: os, software: "sglang" });
    send({ type: "INSTALL_VIRTUAL_SOFTWARE", target: os, software: "vllm" });
    if (source.model.revision === null) send({ type: "REGISTER_MODEL", metadata: source.model.definition });
    for (const pool of facts.pools) {
      const counts = new Map<string, number>();
      for (const owner of pool.owners) {
        const index = counts.get(owner.ownerId) ?? 0;
        counts.set(owner.ownerId, index + 1);
        const kind = pool.kind === "storage" && index === 0 ? "VIRTUAL_STORAGE"
          : pool.kind !== "storage" ? computeAllocations[index] : undefined;
        if (!kind) throw Error(`${id}/${pool.id} · 无法恢复占用 ${owner.id}。`);
        send({ type: "ALLOCATE", allocations: [{
          id: owner.id, ownerId: owner.ownerId, deviceId: pool.id, kind,
          requestedBytes: owner.bytes, method: "configured",
        }] });
      }
    }
    for (const fault of facts.faults) send({ type: "PUT_FAULT", fault });
    return node;
  });
  if (JSON.stringify(captureExpert(nodes, settings)) !== JSON.stringify(source))
    throw Error("重建的物理事实与冻结输入不一致。");
  return nodes;
}
