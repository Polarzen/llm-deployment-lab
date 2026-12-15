import { readFileSync } from "node:fs";
import {
  bindClassroom,
  manifestFingerprint,
  readClassroomManifest,
  reportSnapshot,
} from "../src/classroom.ts";
import { assessLesson } from "../src/classroom-lessons.ts";

const manifest = (file: string) =>
  readClassroomManifest(readFileSync(`examples/classroom/${file}.json`, "utf8"));
const report = (file: string) =>
  reportSnapshot(readFileSync(`examples/report-review/${file}.json`));
const a = report("pressure-left"),
  right = report("pressure-right");
for (const [file, left, r] of [
  ["a-gpu-margin", a, right],
  ["b-sparse-proof", report("sparse-left"), report("phase4-b-context")],
  ["c-bound-kind", report("model-limit"), report("phase4-b-context")],
  ["d-partial-coverage", report("partial"), a],
] as const) {
  const m = manifest(file);
  const bound = bindClassroom(m, { left, right: r });
  if (bound.state !== "ready") throw new Error(`Exercise ${file} not ready`);
  console.log(file, manifestFingerprint(m), JSON.stringify(bound.evaluation));
}
console.log(
  "Swapped:",
  JSON.stringify(bindClassroom(manifest("a-gpu-margin"), { left: right, right: a })),
);
console.log(
  "Inapplicable:",
  JSON.stringify(assessLesson("sparse-proof", 8472, report("partial").report, a.report)),
);
