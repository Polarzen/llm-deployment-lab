import React from "react";
import { expertParameters } from "../src/domain.ts";
import type { FrameworkDraft, previewFramework } from "../src/framework-preflight.ts";
import { workspaceModels } from "../src/model-registry.ts";
import type { WorkspaceSnapshot } from "../src/workspace.ts";

function toggleSummary(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (!event.repeat) {
    const details = event.currentTarget.parentElement;
    if (details instanceof HTMLDetailsElement) details.open = !details.open;
  }
}

const n = (value: number | null | undefined) => value == null ? "Unknown" : value.toLocaleString("en-US");
const bytes = (value: number | null | undefined) => value == null ? "Unknown" : n(value) + " B";

export function ModelArchitecturePanel({ state, draft, preview }: {
  state: WorkspaceSnapshot; draft?: FrameworkDraft; preview?: ReturnType<typeof previewFramework>;
}) {
  const applied = state.deployment?.model;
  const selected = draft?.model ?? applied ?? "gqa";
  const model = [...workspaceModels, ...state.customModels].find(entry => entry.id === selected);
  const geometry = model && expertParameters(model);
  const evidence = preview?.kind === "simulation" ? preview.evidence : undefined;
  const layout = evidence?.cacheDetail;
  const latent = layout && "latentBytes" in layout ? layout : null;
  const target = draft?.modelDeviceId ?? state.deployment?.modelDeviceId;
  const masks = model ? (state.faults ?? []).filter(f => f.enabled && f.kind === "metadata-missing" && f.target === target) : [];
  const applicable = masks.some(f => f.kind === "metadata-missing" && Object.hasOwn(model!, f.field));
  return <section className="framework-preview" data-testid="model-architecture" data-model={selected} data-architecture={model?.architecture}>
    <strong>{model ? (geometry ? "MoE · " : "") + model.architecture.toUpperCase() : "Unknown"} · {selected === applied ? "已应用模型" : "草稿模型"}</strong>
    {selected !== applied && <p>已应用：{applied ?? "无"}。切换草稿不会改动运行或资源账本。</p>}
    {model && <p>总参数 {n(model.parameters)}{geometry && <> · 每 Token 激活 {(geometry.active / 1e9).toLocaleString("en-US")}B · 每层路由 {geometry.activeExperts} / {geometry.routedExperts} · 全驻留 {bytes(2 * geometry.total)}</>}{evidence?.margin != null && <> · GPU 预算差 {bytes(evidence.margin)}</>}</p>}
    <details>
      <summary onKeyDown={toggleSummary}>模型架构与参数</summary>
      {!model ? <p>未登记该模型的架构元数据。</p> : <>
        <p>总参数 {n(model.parameters)} · {model.layers} 层 · 上下文上限 {n(model.maxContext)}</p>
        <p>{model.architecture === "mla" ? <>压缩潜在向量维度 {model.kvLatentDim} · 位置键维度 {model.ropeKeyDim} · 不建立传统 K/V 双缓冲</> :
          <>{model.kvHeads} 个 K/V 头 · 头维度 {model.headDim}</>}</p>
        {geometry && <>
          <p data-testid="expert-parameters" data-total={geometry.total} data-active={geometry.active}>公共 {n(geometry.common)} · 路由专家总量 {n(geometry.totalRouted)} · 每 Token 活跃路由 {n(geometry.activeRouted)} · 每 Token 合计活跃 {n(geometry.active)}（{(geometry.active / geometry.total * 100).toFixed(2)}%）</p>
          <p>{geometry.expertLayers} 专家层 · 每层活跃 {geometry.activeExperts} / {geometry.routedExperts} · 每专家 {n(geometry.parametersPerExpert)} 参数。活跃比例不抵扣常驻权重；完整 FP16 权重 {bytes(2 * geometry.total)}。</p>
        </>}
        {layout && <p data-testid="architecture-cache" data-slots={layout.slots} data-kv-bytes={layout.kvBytes}>分配槽位 {n(layout.slots)} · 每槽 {bytes(layout.bytesPerTokenPerSequence)} · KV {applicable ? "Unknown（有效缺失元数据故障）" : bytes(layout.kvBytes)}。{latent && !applicable && <>权重 {bytes(evidence?.weights)} · 潜在向量每槽 {bytes(latent.latentBytesPerSlot)}、合计 {bytes(latent.latentBytes)} · 位置键每槽 {bytes(latent.ropeKeyBytesPerSlot)}、合计 {bytes(latent.ropeKeyBytes)}。FP16 缓存布局：{state.resourceProfile?.kvLayout==="f16-f16"?"显式配置":"框架默认"}。</>}</p>}
        {masks.map(f => f.kind === "metadata-missing" && <p key={f.id}>{f.field}：{Object.hasOwn(model, f.field) ? "故障适用；运行时元数据未知" : "当前架构无此字段，故障不适用；配置已保留"}</p>)}
        <p>上述结果来自离线模型与理想规则。实际内核、张量布局、通信、工作区和吞吐为 Unknown。</p>
      </>}
    </details>
    <details data-testid="deepseek-v3-reference">
      <summary onKeyDown={toggleSummary}>DeepSeek-V3 · 671B（只读架构参考）</summary>
      <p>约 671B 总参数，约 37B 每 Token 活跃；61 层，前 3 层为稠密层，每个专家层含 256 个路由专家、1 个共享专家，每 Token 选 8 个路由专家。MLA 潜在向量 512 维，位置键 64 维。</p>
      <p>若按 61 层、FP16、8,192 个槽位仅核算压缩缓存载荷，则为 {bytes(61 * (512 + 64) * 2)} / 槽、{bytes(61 * (512 + 64) * 2 * 8192)}。不计分配、工作区和真实后端开销，不可作为运行保证。</p>
      <small>来源：DeepSeek-V3 Technical Report §2 与固定版 671B 配置。不同于 DeepInfer 预检中的 DeepSeek-V4.1-Flash；不可应用或部署。</small>
    </details>
  </section>;
}
