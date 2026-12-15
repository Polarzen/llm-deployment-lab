import { createHash } from "node:crypto";
import {
  assessLesson,
  type LessonId,
  lessonRequirements,
  poolEvidence,
  type Side,
  sides,
} from "./classroom-lessons.ts";
import { readStrictJson } from "./config-draft.ts";
import { isKvLayout } from "./kv-layout.ts";
import { type ReadableReport, readReviewReport } from "./report-review.ts";
import { reportLimit } from "./sweep-report.ts";

export const classroomManifestLimit = 16 * 1024;
export const classroomEvidenceLimit = 64 * 1024;
type Identity = {
  bytes: number;
  sha256: string;
  reportVersion: 1;
  resourceRule: ReadableReport["plan"]["resourceRule"];
  kvLayout: ReadableReport["plan"]["kvLayout"];
  status: ReadableReport["status"];
};
export type ClassroomManifest = {
  kind: "llmlab-classroom-manifest";
  version: 1;
  mode: "Simulation";
  lesson: LessonId;
  lessonVersion: 1;
  axis: "context";
  focus: number | null;
  direction: "right-minus-left";
  left: Identity;
  right: Identity;
  requires: readonly string[];
};
type Snapshot = { report: ReadableReport; identity: Identity };
type Inputs = Record<Side, Snapshot>;
const lessonIds = Object.keys(lessonRequirements) as LessonId[];
const top = [
  "kind",
  "version",
  "mode",
  "lesson",
  "lessonVersion",
  "axis",
  "focus",
  "direction",
  "left",
  "right",
  "requires",
];
const sideKeys = ["bytes", "sha256", "reportVersion", "resourceRule", "kvLayout", "status"];
const states = ["complete", "cancelled", "invalidated", "interrupted"] as const;

function exact(raw: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(raw, k))
  )
    throw new Error(`${field}: 字段集合不符合课堂契约。`);
  return raw as Record<string, unknown>;
}
const safe = (
  raw: unknown,
  min = Number.MIN_SAFE_INTEGER,
  max = Number.MAX_SAFE_INTEGER,
): raw is number =>
  typeof raw === "number" &&
  Number.isSafeInteger(raw) &&
  !Object.is(raw, -0) &&
  raw >= min &&
  raw <= max;
const isLesson = (raw: unknown): raw is LessonId =>
  typeof raw === "string" && lessonIds.includes(raw as LessonId);
const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const normalized = (
  lesson: LessonId,
  focus: number | null,
  left: Identity,
  right: Identity,
): ClassroomManifest => ({
  kind: "llmlab-classroom-manifest",
  version: 1,
  mode: "Simulation",
  lesson,
  lessonVersion: 1,
  axis: "context",
  focus,
  direction: "right-minus-left",
  left,
  right,
  requires: lessonRequirements[lesson],
});
const validFocus = (lesson: LessonId, focus: unknown): focus is number | null =>
  lesson === "bound-kind" ? focus === null : safe(focus, 1);
function inputIdentity(raw: unknown, side: Side): Identity {
  const { bytes, sha256, reportVersion, resourceRule, kvLayout, status } = exact(
    raw,
    sideKeys,
    side,
  );
  if (
    !safe(bytes, 1, reportLimit) ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    reportVersion !== 1 ||
    (resourceRule !== "phase2-resource-v1" && resourceRule !== "phase3-resource-v1") ||
    !isKvLayout(kvLayout) ||
    (resourceRule === "phase2-resource-v1" && kvLayout !== "f16-f16") ||
    !states.includes(status as Identity["status"])
  )
    throw new Error(`${side}: 字节、摘要、规则、布局、报告版本或状态不受支持。`);
  return {
    bytes,
    sha256,
    reportVersion,
    resourceRule,
    kvLayout,
    status: status as Identity["status"],
  };
}
function strict(text: string) {
  let raw: unknown;
  try {
    raw = readStrictJson(text, classroomManifestLimit, 8);
  } catch {
    throw new Error("清单 JSON 无效：检查大小、深度、重复键或语法。");
  }
  for (const [token] of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g)) {
    if (token[0] !== '"' && (/[.Ee]/.test(token) || token === "-0" || !safe(Number(token))))
      throw new Error("清单数字必须用普通十进制安全整数。");
  }
  return raw;
}
export function readClassroomManifest(text: string): ClassroomManifest {
  const d = exact(strict(text), top, "manifest");
  if (
    d.kind !== "llmlab-classroom-manifest" ||
    d.version !== 1 ||
    d.mode !== "Simulation" ||
    d.lessonVersion !== 1 ||
    d.axis !== "context" ||
    d.direction !== "right-minus-left" ||
    !isLesson(d.lesson)
  )
    throw new Error("不支持此课堂清单种类、版本、轴、方向或题型。");
  if (!validFocus(d.lesson, d.focus)) throw new Error("清单焦点不符合题型。");
  const requires = lessonRequirements[d.lesson];
  if (
    !Array.isArray(d.requires) ||
    d.requires.length !== requires.length ||
    requires.some((x, i) => x !== (d.requires as unknown[])[i])
  )
    throw new Error("清单的证据要求与题型不一致。");
  return normalized(
    d.lesson,
    d.focus,
    inputIdentity(d.left, "left"),
    inputIdentity(d.right, "right"),
  );
}
export const manifestFingerprint = (manifest: ClassroomManifest) =>
  digest(JSON.stringify(manifest));
export function reportSnapshot(bytes: Uint8Array): Snapshot {
  if (!bytes.length || bytes.length > reportLimit) throw new Error("报告字节超出限制。");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Report is not valid UTF-8.");
  }
  const report = readReviewReport(text);
  return {
    report,
    identity: {
      bytes: bytes.length,
      sha256: digest(bytes),
      reportVersion: 1,
      resourceRule: report.plan.resourceRule,
      kvLayout: report.plan.kvLayout,
      status: report.status,
    },
  };
}
type PartialInputs = Partial<Inputs>;
const mismatch = (expected: Identity, actual: Snapshot) =>
  sideKeys
    .filter((key) => expected[key as keyof Identity] !== actual.identity[key as keyof Identity])
    .concat(actual.report.plan.axis === "context" ? [] : ["axis"]);
export function bindClassroom(manifest: ClassroomManifest, inputs: PartialInputs) {
  const left = inputs.left,
    right = inputs.right;
  const show = (s: Side) => (inputs[s] ? mismatch(manifest[s], inputs[s] as Snapshot) : null);
  const failures = { left: show("left"), right: show("right") };
  if (!left || !right) return { state: "awaiting" as const, failures };
  if (failures.left?.length || failures.right?.length)
    return {
      state: "mismatch" as const,
      failures,
      swapped: !mismatch(manifest.left, right).length && !mismatch(manifest.right, left).length,
    };
  const evaluation = assessLesson(manifest.lesson, manifest.focus, left.report, right.report);
  if (!evaluation.ok)
    return { state: "inapplicable" as const, failures, reason: evaluation.reason };
  return { state: "ready" as const, failures, inputs: { left, right }, evaluation };
}
export const lessonRequest = (raw: unknown) => {
  const { lesson, focus } = exact(raw, ["lesson", "focus"], "lesson");
  if (!isLesson(lesson) || !validFocus(lesson, focus)) throw new Error("题型或焦点不受支持。");
  return { lesson, focus };
};
export function prepareClassroom(raw: unknown, inputs: Inputs) {
  const { lesson, focus } = lessonRequest(raw);
  const evaluation = assessLesson(lesson, focus, inputs.left.report, inputs.right.report);
  if (!evaluation.ok) return evaluation;
  const manifest = normalized(lesson, focus, inputs.left.identity, inputs.right.identity);
  return { ok: true as const, manifest, fingerprint: manifestFingerprint(manifest), evaluation };
}
function integerAnswer(raw: unknown, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) {
  if (
    typeof raw !== "string" ||
    raw.length > 32 ||
    !/^[-+]?\d+$/.test(raw.trim()) ||
    !safe(Number(raw.trim()), min, max)
  )
    throw new Error("请输入范围内的十进制整数。");
  return Number(raw.trim());
}
function checkedSide(raw: unknown) {
  if (raw !== "left" && raw !== "right") throw new Error("请选择左侧或右侧。");
  return raw;
}
export function classroomEvidence(
  manifest: ClassroomManifest,
  partial: PartialInputs,
  raw: unknown,
  viewed: boolean,
) {
  const bound = bindClassroom(manifest, partial);
  if (bound.state !== "ready") throw new Error("当前输入未绑定或证据不足。");
  const { evaluation, inputs } = bound;
  const { selection, answer } = exact(raw, ["selection", "answer"], "submission");
  const location = exact(selection, ["side", "value"], "selection");
  const side = location.side === "both" ? location.side : checkedSide(location.side);
  const value = location.value;
  if (!safe(value, 1) || !sides.some((s) => inputs[s].report.points.some((p) => p.value === value)))
    throw new Error("请先选择报告中的证据取值。");
  const e = evaluation.expected;
  let supplied:
    | { delta: number; budgetDelta: number; demandDelta: number }
    | { side: Side; value: number }
    | { side: Side; value: number; margin: number }
    | { side: Side; commonExecuted: number; canProve: boolean };
  if ("delta" in e) {
    const a = exact(answer, ["delta", "budgetDelta", "demandDelta"], "answer");
    supplied = {
      delta: integerAnswer(a.delta),
      budgetDelta: integerAnswer(a.budgetDelta),
      demandDelta: integerAnswer(a.demandDelta),
    };
  } else if ("canProve" in e) {
    const a = exact(answer, ["side", "commonExecuted", "canProve"], "answer");
    if (typeof a.canProve !== "boolean") throw new Error("请选择能否证明上限。");
    supplied = {
      side: checkedSide(a.side),
      commonExecuted: integerAnswer(a.commonExecuted, 0, 64),
      canProve: a.canProve,
    };
  } else if ("margin" in e) {
    const a = exact(answer, ["side", "value", "margin"], "answer");
    supplied = {
      side: checkedSide(a.side),
      value: integerAnswer(a.value, 1),
      margin: integerAnswer(a.margin),
    };
  } else {
    const a = exact(answer, ["side", "value"], "answer");
    supplied = { side: checkedSide(a.side), value: integerAnswer(a.value, 1) };
  }
  const correct =
    side === evaluation.selection.side &&
    value === evaluation.selection.value &&
    JSON.stringify(supplied) === JSON.stringify(e);
  return {
    kind: "llmlab-classroom-evidence",
    version: 1,
    mode: "Simulation",
    manifestFingerprint: manifestFingerprint(manifest),
    lesson: manifest.lesson,
    lessonVersion: 1,
    axis: "context",
    direction: "right-minus-left",
    focus: manifest.focus,
    left: {
      role: "left",
      ...inputs.left.identity,
      completed: inputs.left.report.completedPoints,
      total: inputs.left.report.pointCount,
    },
    right: {
      role: "right",
      ...inputs.right.identity,
      completed: inputs.right.report.completedPoints,
      total: inputs.right.report.pointCount,
    },
    coverage: {
      commonPlanned: evaluation.commonPlanned,
      commonExecuted: evaluation.commonExecuted,
    },
    selection: { side, value },
    unit: "B",
    facts: evaluation.evidence.map(({ left, right }) => ({
      left,
      right,
      otherPools: (["ram", "storage"] as const).map((pool) => ({
        left: poolEvidence(inputs.left.report, left.value, pool),
        right: poolEvidence(inputs.right.report, right.value, pool),
      })),
    })),
    operation:
      manifest.lesson === "gpu-margin"
        ? ["budget-minus-demand", "right-minus-left"]
        : ["context-evidence"],
    answer: supplied,
    reference: e,
    outcome: correct ? (viewed ? "correct-after-reference" : "correct") : "retry",
    referenceViewed: viewed,
    limits: [
      "input-digests-match",
      "modeled-evidence-checked",
      "origin-and-independent-work-not-authenticated",
    ],
  };
}
export function classroomEvidenceText(
  evidence: ReturnType<typeof classroomEvidence>,
  format: "json" | "md",
) {
  // The Markdown uses the exact same controlled fields in a plain-text fence.
  const json = `${JSON.stringify(evidence, null, 2)}\n`;
  const output =
    format === "json"
      ? json
      : `# 课堂证据单 · Simulation\n\n来源、身份和独立完成情况未经认证。\n\n\`\`\`text\n${json}\`\`\`\n`;
  if (Buffer.byteLength(output) > classroomEvidenceLimit) throw new Error("证据单超出大小限制。");
  return output;
}
