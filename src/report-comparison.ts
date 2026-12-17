import { inferenceRules } from "./inference-frameworks.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import type { ReadableReport } from "./report-review.ts";

type ReportRow = ReadableReport["points"][number];
type Done = Exclude<ReportRow, { status: "not-run" }>;
const pools = ["gpu", "ram", "storage"] as const;
const fields = [
  "capacityBytes",
  "reservedBytes",
  "otherBytes",
  "effectivePressureBytes",
  "budgetBytes",
  "requiredBytes",
  "committedBytes",
  "differenceBytes",
] as const;
const rootFields = ["weightsBytes", "kBytes", "vBytes", "kvBytes", "fileBytes"] as const;
const done = (p: ReportRow | undefined): p is Done => !!p && p.status !== "not-run";
type Incompatibility = "different-framework-rules" | "different-architecture-rules";
function delta(
  left: number | null,
  right: number | null,
  incompatible: Incompatibility | null = null,
) {
  if (incompatible) return { left, right, difference: null, reason: incompatible };
  if (left === null || right === null)
    return { left, right, difference: null, reason: "unknown" as const };
  const d = right - left;
  return {
    left,
    right,
    difference: Number.isSafeInteger(d) ? d : null,
    reason: Number.isSafeInteger(d) ? null : ("unsafe-difference" as const),
  };
}

function bound(r: ReadableReport) {
  const maximum = r.provenContextMaximum;
  return {
    sampled: r.sampledMaximum,
    claimed: maximum,
    modelMaximum: r.baseline.model?.geometry.maxContext ?? null,
    evidence:
      maximum === null
        ? "not-proven"
        : maximum === r.baseline.model?.geometry.maxContext
          ? "model-bound"
          : "adjacent-resource-shortfall",
  };
}

function overview(r: ReadableReport) {
  const { plan, baseline } = r;
  return {
    version: r.version,
    axis: plan.axis,
    rule: plan.resourceRule,
    layout: plan.kvLayout,
    projectSchema: plan.projectSchema,
    scene: plan.scene,
    status: r.status,
    completed: r.completedPoints,
    count: r.pointCount,
    values: r.points.map((p) => p.value),
    budget: plan.budget.maxPoints,
    source: baseline.settings[plan.axis],
    ...(r.version === 4
      ? {
          sharedPrefixTokens: baseline.settings.sharedPrefixTokens,
          sharedPrefixRule: plan.sharedPrefixRule,
        }
      : {}),
    extraBaseline: r.extraBaseline,
    bound: bound(r),
  };
}

type PrefixField = "declared" | "eligible" | "physicalSlots" | "savedSlots" | "savedKvBytes";

function prefixMetric(p: Done | null, version: number, field: PrefixField) {
  if (!p) return null;
  const cache = p.modelEvidence?.cache;
  if (cache?.prefix) return cache.prefix[field] ?? null;
  if (version >= 4) return null;
  if (field === "declared") return 0;
  if (p.kvBytes === null || !p.events.some((e) => e.stage === "KV_CACHE_ESTIMATED")) return null;
  return field === "physicalSlots" ? (cache?.slots ?? null) : 0;
}

function shapeRow(
  value: number,
  l: ReportRow | undefined,
  r: ReportRow | undefined,
  leftRole: (id: string) => string,
  rightRole: (id: string) => string,
  incompatible: Incompatibility | null,
  expanded: boolean,
  leftVersion: number,
  rightVersion: number,
) {
  const comparable = incompatible === null;
  const state = !l
    ? "right-only"
    : !r
      ? "left-only"
      : !done(l) && !done(r)
        ? "both-not-run"
        : !done(l)
          ? "left-not-run"
          : !done(r)
            ? "right-not-run"
            : "both-executed";
  const pair = done(l) && done(r) ? ([l, r] as const) : null;
  const leftSample = done(l) ? l : null;
  const rightSample = done(r) ? r : null;
  const measured =
    leftSample || rightSample
      ? [
          ...rootFields.map((name) => ({
            name,
            ...delta(leftSample?.[name] ?? null, rightSample?.[name] ?? null, incompatible),
          })),
          ...(expanded
            ? (["latentBytes", "ropeKeyBytes", "bytesPerSlot"] as const).map((name) => ({
                name,
                ...delta(
                  leftSample?.modelEvidence?.cache?.[name] ?? null,
                  rightSample?.modelEvidence?.cache?.[name] ?? null,
                  incompatible,
                ),
              }))
            : []),
          ...(leftVersion === 4 || rightVersion === 4
            ? (
                ["declared", "eligible", "physicalSlots", "savedSlots", "savedKvBytes"] as const
              ).map((name) => ({
                name,
                ...delta(
                  prefixMetric(leftSample, leftVersion, name),
                  prefixMetric(rightSample, rightVersion, name),
                  incompatible,
                ),
              }))
            : []),
        ]
      : [];
  const resources =
    leftSample || rightSample
      ? pools.map((name) => {
          const left = leftSample?.resources[name],
            right = rightSample?.resources[name];
          const budget = delta(left?.budgetBytes ?? null, right?.budgetBytes ?? null, incompatible);
          const required = delta(
            left?.requiredBytes ?? null,
            right?.requiredBytes ?? null,
            incompatible,
          );
          const margin = delta(
            left?.differenceBytes ?? null,
            right?.differenceBytes ?? null,
            incompatible,
          );
          const cause =
            budget.difference === null || required.difference === null
              ? "insufficient-evidence"
              : budget.difference === 0
                ? required.difference === 0
                  ? "unchanged"
                  : "demand-only"
                : required.difference === 0
                  ? "budget-only"
                  : "budget-and-demand";
          return {
            name,
            cause,
            fields: fields.map((field) => ({
              field,
              ...delta(left?.[field] ?? null, right?.[field] ?? null, incompatible),
            })),
            deltaConserved:
              budget.difference === null ||
              required.difference === null ||
              margin.difference === null
                ? null
                : BigInt(margin.difference) ===
                  BigInt(budget.difference) - BigInt(required.difference),
          };
        })
      : [];
  const stageDifference = pair
    ? pair[0].events.findIndex(
        (e, i) =>
          e.stage !== pair[1].events[i]?.stage ||
          e.category !== pair[1].events[i]?.category ||
          leftRole(e.target) !== rightRole(pair[1].events[i]?.target ?? ""),
      )
    : -1;
  const firstEventDifference =
    !pair || !comparable
      ? null
      : stageDifference >= 0
        ? stageDifference
        : pair[0].events.length === pair[1].events.length
          ? null
          : Math.min(pair[0].events.length, pair[1].events.length);
  const numericChange =
    measured.some((x) => x.difference !== null && x.difference !== 0) ||
    resources.some((x) => x.fields.some((f) => f.difference !== null && f.difference !== 0));
  return {
    value,
    state,
    left: l
      ? { index: l.inputIndex, status: l.status, conclusion: done(l) ? l.conclusion : null }
      : null,
    right: r
      ? { index: r.inputIndex, status: r.status, conclusion: done(r) ? r.conclusion : null }
      : null,
    measured,
    resources,
    numericChange,
    firstEventDifference,
    conclusionChange: pair && comparable ? pair[0].conclusion !== pair[1].conclusion : false,
  };
}

function locateRoles(report: ReadableReport) {
  const b = report.baseline;
  const slots = new Map(b.devices.map((d) => [d.alias, d]));
  const selected = b.devices.find((d) => d.kind === "host" && d.enabled);
  const role = (id: string) => {
    const d = slots.get(id);
    if (!d) return id === "virtual-deployment" ? "virtual-deployment" : "unresolved";
    if (id === b.settings.engineDevice) return "selected-engine";
    if (id === b.settings.modelDevice) return "selected-model";
    if (id === selected?.alias) return "active-host";
    if (b.topology.some((e) => e.from === selected?.alias && e.to === id && e.kind === "CONTAINS"))
      return `attached-${d.kind}`;
    return d.kind;
  };
  return role;
}
function conditions(report: ReadableReport) {
  const b = report.baseline,
    axis = report.plan.axis,
    role = locateRoles(report);
  const catalog = referenceModels.find(
    (m) => m.id === b.model?.id && m.revision === b.model?.referenceRevision,
  );
  const ordered = <T>(items: T[]) =>
    items.sort((a, b) => {
      const l = JSON.stringify(a),
        r = JSON.stringify(b);
      return l < r ? -1 : l > r ? 1 : 0;
    });
  const geometry = b.model?.geometry;
  const synthetic =
    b.model?.source === "synthetic-catalog" &&
    workspaceModels.some(
      (entry) =>
        entry.id === b.model?.id &&
        geometry &&
        (
          [
            "architecture",
            "parameters",
            "layers",
            "hidden",
            "heads",
            "kvHeads",
            "headDim",
            "maxContext",
          ] as const
        ).every((key) => entry[key] === geometry[key]) &&
        entry.kvLatentDim === geometry.kvLatentDim &&
        entry.ropeKeyDim === geometry.ropeKeyDim &&
        JSON.stringify(entry.moe) === JSON.stringify(geometry.moe),
    );
  // Aliases are not cross-report identity. Do not preserve foreign text (names, basis, IDs).
  return {
    rule: {
      resourceRule: report.plan.resourceRule,
      layout: report.plan.kvLayout,
      engine: b.settings.engine,
      version: b.settings.engineVersion,
      precision: b.settings.precision,
    },
    model: geometry
      ? {
          architecture: geometry.architecture,
          parameters: geometry.parameters,
          layers: geometry.layers,
          hidden: geometry.hidden,
          heads: geometry.heads,
          kvHeads: geometry.kvHeads,
          headDim: geometry.headDim,
          ...(report.version >= 3
            ? {
                ...(geometry.architecture === "mla"
                  ? { kvLatentDim: geometry.kvLatentDim, ropeKeyDim: geometry.ropeKeyDim }
                  : {}),
                ...(geometry.moe ? { moe: geometry.moe } : {}),
              }
            : {}),
          maxContext: geometry.maxContext,
          source: b.model?.source ?? null,
          revision: catalog?.revision ?? null,
          identityComplete: synthetic || !!catalog,
        }
      : null,
    fixed: {
      context: axis === "context" ? null : b.settings.context,
      parallel: axis === "parallel" ? null : b.settings.parallel,
      gpuLayers: axis === "gpuLayers" ? null : b.settings.gpuLayers,
      ...(report.version === 4 ? { sharedPrefixTokens: b.settings.sharedPrefixTokens } : {}),
    },
    devices: ordered(
      b.devices.map((d) => ({
        role: role(d.alias),
        kind: d.kind,
        enabled: d.enabled,
        capacity: d.capacityBytes,
        reserved: d.reservedBytes,
      })),
    ),
    topology: ordered(
      b.topology.map((e) => ({ from: role(e.from), to: role(e.to), kind: e.kind })),
    ),
    environments: ordered(
      b.environments.map((e) => ({
        role: role(e.device),
        platform: e.platform,
        installed: e.engineInstalled,
      })),
    ),
    reservations: ordered(
      b.externalReservations.map((e) => ({
        ownerRole: role(e.owner),
        pool: role(e.pool),
        kind: e.kind,
        method: e.method,
        bytes: e.bytes,
      })),
    ),
    faults: ordered(
      b.faults.map((f) => ({
        target: role(f.target),
        enabled: f.enabled,
        kind: f.kind,
        bytes: f.bytes,
        field: f.missingField,
        version: f.conflictingVersion,
      })),
    ),
    ambiguousRoles: [
      ...new Set(b.devices.map((d) => role(d.alias)).filter((x, i, a) => a.indexOf(x) !== i)),
    ].sort(),
  };
}
function compareConditions(l: ReadableReport, r: ReadableReport) {
  const left = conditions(l),
    right = conditions(r);
  const areas = [
    "rule",
    "model",
    "fixed",
    "devices",
    "topology",
    "environments",
    "reservations",
    "faults",
  ] as const;
  return {
    left,
    right,
    changed: areas.filter((key) => {
      if (key === "fixed")
        return (
          JSON.stringify({
            ...left.fixed,
            sharedPrefixTokens: left.fixed.sharedPrefixTokens ?? 0,
          }) !==
          JSON.stringify({
            ...right.fixed,
            sharedPrefixTokens: right.fixed.sharedPrefixTokens ?? 0,
          })
        );
      return JSON.stringify(left[key]) !== JSON.stringify(right[key]);
    }),
    modelIdentityUnverified: !left.model?.identityComplete || !right.model?.identityComplete,
    uniqueAttributionNotGuaranteed:
      left.ambiguousRoles.length > 0 ||
      right.ambiguousRoles.length > 0 ||
      !left.model?.identityComplete ||
      !right.model?.identityComplete,
  };
}

export function compareReports(left: ReadableReport, right: ReadableReport) {
  const l = overview(left),
    r = overview(right);
  const newRule = (rule: string) => rule === inferenceRules.vllm || rule === inferenceRules.sglang;
  const expanded = left.version >= 3 || right.version >= 3;
  const lg = left.baseline.model?.geometry;
  const rg = right.baseline.model?.geometry;
  const incompatibility: Incompatibility | null =
    l.rule !== r.rule && (newRule(l.rule) || newRule(r.rule))
      ? "different-framework-rules"
      : expanded &&
          lg &&
          rg &&
          ((lg.architecture === "mla") !== (rg.architecture === "mla") || !!lg.moe !== !!rg.moe)
        ? "different-architecture-rules"
        : null;
  const incompatible =
    incompatibility === "different-framework-rules"
      ? "Different framework resource rules: source evidence is shown separately."
      : incompatibility === "different-architecture-rules"
        ? "Different model architecture rules: source evidence is shown separately."
        : null;
  const lmap = new Map(left.points.map((p) => [p.value, p]));
  const rmap = new Map(right.points.map((p) => [p.value, p]));
  const values = [...new Set([...l.values, ...r.values])].sort((x, y) => x - y);
  const lRole = locateRoles(left),
    rRole = locateRoles(right);
  const rows =
    l.axis === r.axis
      ? values.map((value) =>
          shapeRow(
            value,
            lmap.get(value),
            rmap.get(value),
            lRole,
            rRole,
            incompatibility,
            expanded,
            left.version,
            right.version,
          ),
        )
      : [];
  const common = rows.filter((row) => lmap.has(row.value) && rmap.has(row.value));
  const completed = common.filter((row) => row.state === "both-executed");
  return {
    kind: "llmlab-report-comparison",
    version: expanded || incompatible ? 2 : 1,
    mode: "Simulation",
    direction: "right-minus-left",
    ...(incompatible ? { incompatible } : {}),
    left: l,
    right: r,
    alignment:
      l.axis !== r.axis ? "axis-mismatch" : common.length ? "same-axis" : "no-common-values",
    conditions: compareConditions(left, right),
    commonValues: common.length,
    comparedValues: completed.length,
    rows,
    firstNumericDifference: completed.find((x) => x.numericChange)?.value ?? null,
    firstConclusionChange: completed.find((x) => x.conclusionChange)?.value ?? null,
    firstEventDifference: completed.find((x) => x.firstEventDifference !== null)?.value ?? null,
    limits: [
      "Arithmetic comparison of claimed Simulation evidence only.",
      "Does not prove origin, hardware performance, or actual engine compatibility.",
    ],
  };
}

export type ReportComparison = ReturnType<typeof compareReports>;
export function hasComparableNumericEvidence(summary: ReportComparison) {
  return summary.rows.some(
    (row) =>
      row.state === "both-executed" &&
      (row.measured.some((x) => x.difference !== null) ||
        row.resources.some((pool) => pool.fields.some((x) => x.difference !== null))),
  );
}

export function reviewSummaryText(summary: ReportComparison, format: "json" | "md"): string {
  if (format === "json") return `${JSON.stringify(summary, null, 2)}\n`;
  const byte = (value: number | null) => (value === null ? "Unknown" : `${String(value)} B`);
  const lines = [
    "# Offline report comparison 璺?Simulation",
    "",
    "Direction: right minus left.",
    "",
    "Alignment: " +
      summary.alignment +
      ". Common samples: " +
      summary.commonValues +
      ". Both executed: " +
      summary.comparedValues +
      ".",
    "",
  ];
  if (summary.incompatible) lines.push(`Comparability: ${summary.incompatible}`, "");
  const difference = (value: number | null) =>
    summary.incompatible ? "Not comparable" : byte(value);
  for (const [label, report] of [
    ["Left", summary.left],
    ["Right", summary.right],
  ] as const) {
    lines.push(
      `## ${label}`,
      "",
      `Report v${report.version}; axis ${report.axis}; rule ${report.rule}; layout ${report.layout}`,
      `Batch: ${report.status} (${report.completed}/${report.count}); source: ${report.source}`,
      `Samples: ${report.values.join(", ")}`,
      "Sampled maximum: " +
        (report.bound.sampled ?? "Unknown") +
        "; claimed bound: " +
        (report.bound.claimed ?? "not proven") +
        " (" +
        report.bound.evidence +
        "); model limit: " +
        (report.bound.modelMaximum ?? "Unknown"),
      "",
    );
  }
  lines.push(
    `First numeric difference: ${summary.firstNumericDifference ?? (summary.incompatible ? "not comparable" : hasComparableNumericEvidence(summary) ? "none in compared subset" : "not calculated")}`,
    `First conclusion change: ${summary.firstConclusionChange ?? (summary.incompatible ? "not comparable" : summary.comparedValues ? "none in compared subset" : "not calculated")}`,
    `First event change: ${summary.firstEventDifference ?? (summary.incompatible ? "not comparable" : summary.comparedValues ? "none in compared subset" : "not calculated")}`,
    "",
  );
  lines.push(
    `Fixed condition changes: ${summary.conditions.changed.join(", ") || "none observed"}`,
  );
  if (summary.conditions.uniqueAttributionNotGuaranteed)
    lines.push("Some entity identities or attributions cannot be uniquely verified.");
  for (const row of summary.rows) {
    lines.push(
      `### ${row.value} 璺?${row.state}`,
      "",
      "Conclusions: " +
        (row.left?.conclusion ?? row.left?.status ?? "not sampled") +
        " 閳?" +
        (row.right?.conclusion ?? row.right?.status ?? "not sampled"),
    );
    const countFields = ["declared", "eligible", "physicalSlots", "savedSlots"];
    for (const m of row.measured) {
      if (countFields.includes(m.name)) {
        lines.push(
          `- ${m.name}: ${m.left ?? "Unknown"} / ${m.right ?? "Unknown"}; difference ${m.difference ?? "not calculated"}`,
        );
        continue;
      }
      lines.push(`- ${m.name}: ${byte(m.left)} / ${byte(m.right)}; 铻?${difference(m.difference)}`);
    }
    for (const pool of row.resources) {
      lines.push(`- ${pool.name} (${pool.cause})`);
      for (const m of pool.fields)
        lines.push(
          `  - ${m.field}: ${byte(m.left)} / ${byte(m.right)}; 铻?${difference(m.difference)}`,
        );
    }
    lines.push("");
  }
  lines.push("## Limits", "", ...summary.limits.map((s) => `- ${s}`), "");
  return lines.join("\n");
}
