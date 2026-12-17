import { readStrictJson } from "./config-draft.ts";
import { readSweepPlan, sweepPlanText } from "./sweep-plan.ts";
import type { SweepPoint, SweepResults } from "./sweep-run.ts";

export const reportLimit = 1024 * 1024;
export const reportKind = "llmlab-sweep-report";
export type ReportFormat = "json" | "md";

function difference(point: SweepPoint, baseline: SweepPoint | null) {
  const delta = (left: number | null, right: number | null | undefined) =>
    left === null || right === null || right === undefined ? null : left - right;
  const same = baseline?.scope === point.scope ? baseline : null;
  let firstDifference: string | null = null;
  if (baseline) {
    const index = point.events.findIndex(
      (event, i) =>
        event.stage !== baseline.events[i]?.stage || event.target !== baseline.events[i]?.target,
    );
    if (index >= 0) firstDifference = point.events[index].stage;
    else if (point.events.length !== baseline.events.length)
      firstDifference = "different logical stopping stage";
    else if (point.kvBytes !== baseline.kvBytes || point.weightsBytes !== baseline.weightsBytes)
      firstDifference = "weights or KV evidence differs";
    else if (
      point.resources.gpu.requiredBytes !== baseline.resources.gpu.requiredBytes ||
      point.resources.ram.requiredBytes !== baseline.resources.ram.requiredBytes
    )
      firstDifference = "requested pool allocation differs";
  }
  return {
    firstDifference,
    weightsBytes: delta(point.weightsBytes, baseline?.weightsBytes),
    kvBytes: delta(point.kvBytes, baseline?.kvBytes),
    gpuBytes: delta(point.resources.gpu.requiredBytes, same?.resources.gpu.requiredBytes),
    ramBytes: delta(point.resources.ram.requiredBytes, same?.resources.ram.requiredBytes),
    storageBytes: delta(
      point.resources.storage.requiredBytes,
      same?.resources.storage.requiredBytes,
    ),
  };
}

export function reportObject(result: SweepResults) {
  return {
    kind: reportKind,
    version: result.plan.version,
    mode: "Simulation",
    status: result.status,
    incomplete: result.status !== "complete",
    reason: result.reason,
    plan: result.plan,
    baseline: result.baseline,
    baselinePoint: result.baselinePoint,
    extraBaseline: result.extraBaseline,
    pointCount: result.points.length,
    completedPoints: result.points.filter((point) => point.status !== "not-run").length,
    ruleSources: [
      "docs/research/RESOURCE_EVIDENCE.md",
      "docs/architecture/OFFLINE_EXPERIMENT_PLANS.md",
    ],
    points: result.points.map((point) =>
      point.status === "not-run"
        ? point
        : { ...point, comparedWithSource: difference(point, result.baselinePoint) },
    ),
    sampledMaximum: result.sampledMaximum,
    provenContextMaximum: result.provenContextMaximum,
    limits: [
      "Analytical Estimate only; not real hardware measurements.",
      "Unmodeled: activations, runtime buffers, backend support and performance.",
      "Unknown is null with an explanation; zero means a known zero.",
      "Use the original stopped project and plan. Recreate external reservations and enabled faults from the aliased inputs if not saved in the original project.",
      "Never open this report as a project or execute it as a plan.",
    ],
  };
}
type Report = ReturnType<typeof reportObject>;

function dimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}
function shape(value: unknown, allowed: string): Record<string, unknown> {
  const fields = allowed.split(" ");
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(value, key))
  )
    throw new Error("Unsupported report fields");
  return value as Record<string, unknown>;
}

function arrayShape(value: unknown, fields: string) {
  if (!Array.isArray(value)) throw new Error("Invalid report list");
  for (const row of value) shape(row, fields);
}

function pointShape(value: unknown, withDifference: boolean, expanded: boolean, prefix: boolean) {
  const p = shape(
    value,
    "value inputIndex status scope conclusion diagnosis weightsBytes kBytes vBytes kvBytes fileBytes resources events" +
      (expanded ? " modelEvidence" : "") +
      (withDifference ? " comparedWithSource" : ""),
  );
  if (expanded) {
    const model = shape(p.modelEvidence, "experts cache");
    if (model.experts !== null)
      shape(
        model.experts,
        "rule total common totalRouted activeRouted active expertLayers routedExperts activeExperts parametersPerExpert",
      );
    if (model.cache !== null) {
      const cache = shape(
        model.cache,
        "slots paddingSlots bytesPerSlot latentBytesPerSlot ropeKeyBytesPerSlot latentBytes ropeKeyBytes" +
          (prefix ? " prefix" : ""),
      );
      if (prefix && cache.prefix !== null)
        shape(
          cache.prefix,
          "rule declared blockSize eligible unsharedPrefixTail privateSuffixPerSequence paddingPerSequence privateSlotsPerSequence independentSlots savedSlots physicalSlots paddingSlots independentKvBytes independentRequiredBytes savedKvBytes",
        );
    }
  }
  const resources = shape(p.resources, "gpu ram storage");
  for (const pool of Object.values(resources))
    shape(
      pool,
      "capacityBytes reservedBytes otherBytes effectivePressureBytes budgetBytes requiredBytes committedBytes differenceBytes unknown",
    );
  arrayShape(p.events, "stage category target basis");
  if (withDifference)
    shape(
      p.comparedWithSource,
      "firstDifference weightsBytes kvBytes gpuBytes ramBytes storageBytes",
    );
  return p;
}

function baselineShape(value: unknown, expanded: boolean, prefix: boolean) {
  const b = shape(
    value,
    "settings resourceRule kvLayout model devices topology environments externalReservations faults modelSourceKind",
  );
  shape(
    b.settings,
    "engine engineVersion engineDevice modelDevice context parallel gpuLayers precision" +
      (prefix ? " sharedPrefixTokens" : ""),
  );
  if (b.model !== null) {
    const model = shape(b.model, "id category source referenceRevision geometry");
    const g = model.geometry as { architecture?: unknown; moe?: unknown } | null;
    const latent = expanded && g?.architecture === "mla";
    const hasMoe = expanded && !!g && Object.hasOwn(g, "moe");
    const geometry = shape(
      model.geometry,
      "architecture parameters layers hidden heads maxContext " +
        (latent ? "kvLatentDim ropeKeyDim" : "kvHeads headDim") +
        (hasMoe ? " moe" : ""),
    );
    if (hasMoe) shape(geometry.moe, "expertLayers routedExperts activeExperts parametersPerExpert");
    if (
      !expanded &&
      (g?.architecture === "mla" || (typeof model.id === "string" && model.id.startsWith("lab:")))
    )
      throw new Error("Legacy report cannot contain a Phase 17 model");
  }
  arrayShape(b.devices, "alias kind enabled capacityBytes reservedBytes");
  arrayShape(b.topology, "from to kind");
  arrayShape(b.environments, "device platform engineInstalled");
  arrayShape(b.externalReservations, "owner pool kind bytes method");
  arrayShape(b.faults, "target enabled kind bytes missingField conflictingVersion");
}

export function readSweepReport(text: string): Report {
  const input = readStrictJson(text, reportLimit, 20) as Partial<Report> | null;
  if (
    !input ||
    typeof input !== "object" ||
    input.kind !== reportKind ||
    (input.version !== 1 && input.version !== 2 && input.version !== 3 && input.version !== 4) ||
    input.mode !== "Simulation" ||
    !Array.isArray(input.points) ||
    !input.plan ||
    !input.baseline ||
    !Array.isArray(input.ruleSources) ||
    !Array.isArray(input.limits) ||
    !["complete", "cancelled", "invalidated", "interrupted"].includes(input.status ?? "") ||
    input.incomplete !== (input.status !== "complete")
  )
    throw new Error("Invalid Simulation report version or fields");
  shape(
    input,
    "kind version mode status incomplete reason plan baseline baselinePoint extraBaseline pointCount completedPoints ruleSources points sampledMaximum provenContextMaximum limits",
  );
  const expanded = input.version >= 3;
  const prefix = input.version === 4;
  baselineShape(input.baseline, expanded, prefix);
  if (input.baselinePoint !== null) pointShape(input.baselinePoint, false, expanded, prefix);
  const plan = readSweepPlan(JSON.stringify(input.plan));
  if (plan.version !== input.version) throw new Error("Report and plan formats differ");
  const ordered = plan.values
    .map((value, inputIndex) => ({ value, inputIndex }))
    .sort((a, b) => a.value - b.value);
  if (
    input.pointCount !== ordered.length ||
    input.points.length !== ordered.length ||
    input.completedPoints !== input.points.filter((p) => p.status !== "not-run").length ||
    (!input.incomplete && input.completedPoints !== ordered.length)
  )
    throw new Error("Inconsistent report counts");
  for (const [index, p] of input.points.entries()) {
    if (
      !p ||
      p.value !== ordered[index].value ||
      p.inputIndex !== ordered[index].inputIndex ||
      !["not-run", "ready", "failed", "rejected"].includes(p.status)
    )
      throw new Error("Invalid report point");
    if (p.status === "not-run") shape(p, "value inputIndex status");
    else pointShape(p, true, expanded, prefix);
    if (
      p.status !== "not-run" &&
      (!p.resources?.gpu ||
        !p.resources.ram ||
        !p.resources.storage ||
        typeof p.conclusion !== "string" ||
        !Array.isArray(p.diagnosis))
    )
      throw new Error("Incomplete report point evidence");
  }
  const verify = (value: unknown): void => {
    if (typeof value === "number" && !dimension(value)) throw new Error("Unsafe number in report");
    if (value && typeof value === "object") for (const item of Object.values(value)) verify(item);
  };
  verify(input);
  return input as Report;
}

export function sweepReportJson(result: SweepResults): string {
  const output = `${JSON.stringify(reportObject(result), null, 2)}\n`;
  readSweepReport(output);
  return output;
}

// Escape all Markdown syntax, HTML, line breaks and control bytes even for malicious IPC input.
function md(value: unknown): string {
  if (value === null || value === undefined) return "Unknown";
  return String(value)
    .replace(/\s/g, " ")
    .replace(/[^\p{L}\p{N} ,:]/gu, (symbol) => `&#${symbol.codePointAt(0)};`);
}
const bytes = (n: number | null) => (n === null ? "Unknown" : `${md(n)} B`);
export function sweepReportMarkdown(report: Report): string {
  const plan = report.plan;
  const lines = [
    `# ${report.incomplete ? "Incomplete " : ""}Experiment report · Simulation`,
    "",
    `Status: ${md(report.status)}${report.reason ? ` · ${md(report.reason)}` : ""}`,
    "Scene " +
      md(plan.scene) +
      " · project v" +
      md(plan.projectSchema) +
      " · " +
      md(plan.resourceRule) +
      " · " +
      md(plan.kvLayout) +
      " · axis " +
      md(plan.axis),
    "Budget " +
      md(plan.budget.maxPoints) +
      " · completed " +
      md(report.completedPoints) +
      "/" +
      md(report.pointCount) +
      " · separate baseline: " +
      md(report.extraBaseline),
    "",
    "| Value | Entry index | Evidence scope | GPU need | GPU difference | RAM need | RAM difference | Conclusion | Diagnosis |",
    "|---:|---:|---|---:|---:|---:|---:|---|---|",
  ];
  for (const p of report.points) {
    const cells =
      p.status === "not-run"
        ? [
            md(p.value),
            md(p.inputIndex),
            "Not run",
            "Unknown",
            "Unknown",
            "Unknown",
            "Unknown",
            "Not run",
            "",
          ]
        : [
            md(p.value),
            md(p.inputIndex),
            md(p.scope),
            bytes(p.resources.gpu.requiredBytes),
            bytes(p.resources.gpu.differenceBytes),
            bytes(p.resources.ram.requiredBytes),
            bytes(p.resources.ram.differenceBytes),
            md(p.conclusion),
            md(p.diagnosis.join(", ")),
          ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  lines.push(
    "",
    `Sampled maximum: ${md(report.sampledMaximum)}`,
    `Verified context bound: ${md(report.provenContextMaximum)}`,
    "",
    "## Reproduce offline",
    "",
    "Open the same stopped project and scene. Restore the external reservations and enabled virtual faults below when needed. Import the following plan, validate it, then explicitly run it.",
    "",
    ...sweepPlanText(plan)
      .trimEnd()
      .split("\n")
      .map((line) => `    ${line}`),
    "",
    "## Bound inputs (safe aliases)",
    "",
    ...JSON.stringify(report.baseline, null, 2)
      .split("\n")
      .map((line) => `    ${line}`),
    "",
    "## Evidence and differences",
    "",
  );
  if (report.baselinePoint)
    lines.push(
      "Source reference: " +
        md(report.baselinePoint.value) +
        " · " +
        md(report.baselinePoint.conclusion) +
        " · GPU " +
        bytes(report.baselinePoint.resources.gpu.requiredBytes) +
        " · RAM " +
        bytes(report.baselinePoint.resources.ram.requiredBytes),
      "",
    );
  for (const p of report.points)
    if (p.status !== "not-run") {
      lines.push(
        `### ${md(p.value)} · ${md(p.conclusion)}`,
        "",
        report.baseline.model?.geometry.architecture === "mla"
          ? "Weight / Compressed KV / Position Key / KV / File: " +
              [
                p.weightsBytes,
                p.modelEvidence?.cache?.latentBytes ?? null,
                p.modelEvidence?.cache?.ropeKeyBytes ?? null,
                p.kvBytes,
                p.fileBytes,
              ]
                .map(bytes)
                .join(" / ")
          : "Weight / K / V / KV / File: " +
              [p.weightsBytes, p.kBytes, p.vBytes, p.kvBytes, p.fileBytes].map(bytes).join(" / "),
        `First difference against source: ${md(p.comparedWithSource?.firstDifference)}`,
        "",
      );
      if (p.modelEvidence?.experts) {
        const e = p.modelEvidence.experts;
        lines.push(
          `Total parameters: ${e.total}; active per token: ${e.active}; routed ${e.activeExperts}/${e.routedExperts} per expert layer.`,
        );
      }
      if (p.modelEvidence?.cache) {
        const c = p.modelEvidence.cache;
        if (c.prefix) {
          const x = c.prefix;
          lines.push(
            `Prefix ${x.rule}: declared ${x.declared}, eligible ${x.eligible}, private prefix tail ${x.unsharedPrefixTail}; physical slots ${x.physicalSlots}; saved ${x.savedSlots ?? "Unknown"} slots and ${bytes(x.savedKvBytes)}.`,
          );
        }
        lines.push(
          `Reserved slots: ${c.slots}; padding: ${c.paddingSlots}; bytes per slot: ${c.bytesPerSlot}.`,
        );
      }
      for (const pool of ["gpu", "ram", "storage"] as const) {
        const row = p.resources[pool];
        lines.push(
          "- " +
            pool +
            ": capacity " +
            bytes(row.capacityBytes) +
            ", reserved " +
            bytes(row.reservedBytes) +
            ", others " +
            bytes(row.otherBytes) +
            ", pressure " +
            bytes(row.effectivePressureBytes) +
            ", budget " +
            bytes(row.budgetBytes) +
            ", need " +
            bytes(row.requiredBytes) +
            ", committed " +
            bytes(row.committedBytes) +
            ", difference " +
            bytes(row.differenceBytes) +
            (row.unknown ? ` (${md(row.unknown)})` : ""),
        );
      }
      lines.push("");
    }
  lines.push(
    "## Limits and provenance",
    "",
    ...report.limits.map((note) => `- ${md(note)}`),
    ...report.ruleSources.map((source) => `- ${md(source)}`),
    "",
  );
  const output = lines.join("\n");
  if (new TextEncoder().encode(output).length > reportLimit)
    throw new Error("Markdown report exceeds 1 MiB");
  return output;
}
