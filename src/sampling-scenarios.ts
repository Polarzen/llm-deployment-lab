export type Token = Readonly<{ id: number; label: string }>;
export type Score = Readonly<{ id: number; logit: number }>;
export type Scenario = Readonly<{
  id: string;
  tokens: readonly Token[];
  prefix: readonly number[];
  eos: number | null;
  rows: Readonly<Record<string, readonly Score[]>>;
}>;
const tokens = (...labels: string[]) => labels.map((label, id) => ({ id, label }));
const weighted = (...items: [number, number][]) =>
  items.map(([id, weight]) => ({ id, logit: Math.log(weight) }));

export const scenarios = {
  "weather-v1": {
    id: "weather-v1",
    tokens: tokens("云", "雨", "风", "雪"),
    prefix: [],
    eos: null,
    rows: { "*": weighted([0, 4], [1, 2], [2, 1], [3, 1]) },
  },
  "repeat-v1": {
    id: "repeat-v1",
    tokens: tokens("再", "出发", "停", "慢"),
    prefix: [0, 3, 0],
    eos: null,
    rows: { "*": [2, 1.5, 0, -1].map((logit, id) => ({ id, logit })) },
  },
  "story-v1": {
    id: "story-v1",
    tokens: tokens("小猫", "小狗", "看见", "追着", "月亮", "蝴蝶", "。", "〈EOS〉"),
    prefix: [],
    eos: 7,
    rows: {
      start: weighted([0, 3], [1, 1]),
      0: weighted([2, 3], [3, 1]),
      1: weighted([2, 1], [3, 3]),
      2: weighted([4, 3], [5, 1]),
      3: weighted([4, 1], [5, 3]),
      4: weighted([6, 1]),
      5: weighted([6, 1]),
      6: weighted([7, 3], [0, 1]),
    },
  },
} as const satisfies Record<string, Scenario>;
export type ScenarioId = keyof typeof scenarios;
