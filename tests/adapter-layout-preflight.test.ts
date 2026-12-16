import assert from "node:assert/strict";
import test from "node:test";
import {
  type AdapterLayoutDraft,
  type AdapterLayoutId,
  adapterLayoutLimits,
  compareAdapterMemory,
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
  inspectAdapterLayout,
} from "../src/adapter-memory.ts";

const raw: AdapterLayoutDraft = {
  firstLayer: "8",
  lastLayer: "32",
  rank: "192",
  sequenceLength: "4096",
  targets: ["q_proj", "v_proj"],
};
const wide = "wide-gqa-v1";
const small = "small-mha-v1";

test("preflight reports independent limits without writing the raw draft", () => {
  const before = structuredClone(raw);
  assert.deepEqual(inspectAdapterLayout(wide, raw).issues, []);
  const check = inspectAdapterLayout(small, raw);
  assert.deepEqual(
    check.issues.map((x) => [x.field, x.kind, x.max]),
    [
      ["firstLayer", "above", 2],
      ["lastLayer", "above", 2],
      ["rank", "above", 128],
      ["sequenceLength", "above", 2048],
    ],
  );
  assert.deepEqual(check.limits.rankTargets, ["q_proj", "v_proj"]);
  assert.deepEqual(raw, before);
});

test("parser retains valid leading zeros, reports invalid raw text and blocks uninferred rank repair", () => {
  for (const rank of ["", " ", "1.2", "1e2", "-2", "9007199254740992"]) {
    const seen = inspectAdapterLayout(small, { ...raw, firstLayer: "002", rank, targets: [] });
    assert.equal(seen.values.firstLayer, 2);
    assert.equal(seen.values.rank, null);
    assert.deepEqual(
      seen.issues.map((x) => [x.field, x.kind]),
      [
        ["lastLayer", "above"],
        ["rank", "text"],
        ["sequenceLength", "above"],
        ["targets", "targets"],
      ],
    );
    assert.equal(seen.limits.rank, null);
  }
  const inverted = inspectAdapterLayout(small, {
    ...raw,
    firstLayer: "02",
    lastLayer: "01",
    rank: "0128",
    sequenceLength: "02048",
  });
  assert.deepEqual(
    inverted.issues.map((x) => [x.field, x.kind]),
    [["lastLayer", "inverted"]],
  );
  assert.equal(inverted.values.rank, 128);
});

test("strict limits agree with the original estimator at and one past each boundary", () => {
  for (const [id, layer, rank, length] of [
    [small, 2, 128, 2048],
    [wide, 32, 256, 8192],
  ] as const) {
    for (const targets of [["q_proj"], ["k_proj", "down_proj"]] as const) {
      const allowed = {
        ...defaultAdapterPlan(id, "lora"),
        targets: [...targets],
        lastLayer: layer,
        rank,
        sequenceLength: length,
      };
      assert.doesNotThrow(() => estimateAdapterMemory(id, allowed, DEFAULT_ADAPTER_BUDGET));
      assert.equal(adapterLayoutLimits(id, targets).rank, rank);
      for (const [field, max] of [
        ["lastLayer", layer],
        ["rank", rank],
        ["sequenceLength", length],
      ] as const) {
        const bad = { ...allowed, [field]: max + 1 };
        assert.throws(() => estimateAdapterMemory(id, bad, DEFAULT_ADAPTER_BUDGET), { field });
        const check = inspectAdapterLayout(id, {
          firstLayer: "1",
          lastLayer: String(bad.lastLayer),
          rank: String(bad.rank),
          sequenceLength: String(bad.sequenceLength),
          targets,
        });
        assert.deepEqual(
          check.issues.map((x) => [x.field, x.max]),
          [[field, max]],
        );
      }
    }
  }
});

test("independent Phase 15 hand cases retain exact bytes and signed differences", () => {
  function compute(id: AdapterLayoutId, rank: number) {
    return (["lora", "qlora"] as const).map((method) =>
      estimateAdapterMemory(
        id,
        { ...defaultAdapterPlan(id, method), rank },
        DEFAULT_ADAPTER_BUDGET,
      ),
    );
  }
  const w = compute(wide, 16),
    s = compute(small, 16),
    fixed = compute(small, 128);
  assert.deepEqual(
    w.map((x) => x.peakBytes),
    [12518432768, 4456980480],
  );
  assert.deepEqual(
    s.map((x) => x.peakBytes),
    [270714112, 270286080],
  );
  assert.deepEqual(
    fixed.map((x) => x.peakBytes),
    [272549120, 272121088],
  );
  assert.deepEqual(
    fixed.map((x) => x.trainableParameters),
    [131072, 131072],
  );
  assert.equal(
    compareAdapterMemory(s[0]!, s[1]!).find((x) => x.field === "peakBytes")?.delta,
    -428032,
  );
});
