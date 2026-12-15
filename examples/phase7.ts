import {
  counts,
  finish,
  firstDifferences,
  leftDefault,
  parseControl,
  preview,
  samplingVersion,
  start,
  step,
} from "../src/sampling.ts";
import { scenarios } from "../src/sampling-scenarios.ts";

const weather = scenarios["weather-v1"],
  story = scenarios["story-v1"],
  repeat = scenarios["repeat-v1"];
const show = (tag: string, s: ReturnType<typeof start>) => {
  console.log(
    tag,
    JSON.stringify({
      version: samplingVersion,
      scenario: s.scenario.id,
      seed: s.seed,
      prefix: s.scenario.prefix,
      first: firstDifferences(s),
      sides: [s.left, s.right].map((l) => ({
        params: l.params,
        stop: l.stop,
        steps: l.steps.map((x) => ({
          id: x.id,
          random: x.random,
          entropy: x.dist.finalEntropy,
          candidates: x.dist.rows.map((r) => ({
            id: r.id,
            p: r.final,
            excluded: r.why,
            penalized: r.penalized,
          })),
        })),
      })),
    }),
  );
};
show("A default", step(start(weather)));
show("A 2.00", step(start(weather, 1000, 12, leftDefault, { ...leftDefault, temperature: 200 })));
show(
  "B K before P",
  step(
    start(weather, 1000, 12, { ...leftDefault, topP: 65 }, { ...leftDefault, topP: 65, topK: 2 }),
  ),
);
show("C repeat", step(start(repeat, 1000, 12, leftDefault, { ...leftDefault, penalty: 200 })));
const a = start(weather);
const d = preview(a, "left")?.dist;
if (!d) throw Error("Missing preview");
for (const seed of [0, 42, 1000]) console.log("D frequencies", seed, counts(d, seed, 1000));
console.log("D independent 10000", counts(d, 1000, 10000));
show("E story branch", finish(start(story, 1500)));
show("F copied", step(start(weather, 1000, 12, leftDefault, leftDefault)));
try {
  parseControl("temperature", "NaN");
} catch (e) {
  console.log("Reject:", e instanceof Error ? e.message : "invalid");
}
