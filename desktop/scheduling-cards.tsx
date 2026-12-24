import React from "react";
import {
  cardBills,
  memoryStats,
  scheduleAt,
  type SchedulingComparison,
} from "../src/request-scheduling.ts";
import { prefillAt, type PrefillComparison } from "../src/prefill-scheduling.ts";
import { bindKvCoverage, type KvObservation } from "../src/kv-coverage.ts";

type Props = {
  timeline: SchedulingComparison | PrefillComparison;
  step: number;
  phase: KvObservation;
  selected: string;
  device: string;
  side: "left" | "right";
  choose: (id: string) => void;
  select: (id: string) => void;
  jump: (t: number) => void;
  onSide?: (side: "left" | "right") => void;
  locate?: (id: string, origin: HTMLElement) => void;
};
const n = (x: number) => x.toLocaleString("en-US");
export function defaultDevice(
  timeline: Props["timeline"],
  step: number,
  selected: string,
  side: "left" | "right",
) {
  const cards = timeline.origin.cards;
  if (!cards) return "";
  const left = side === "left";
  const run =
    "fixed" in timeline
      ? left
        ? timeline.fixed
        : timeline.continuous
      : left
        ? timeline.whole
        : timeline.chunked;
  if (!run || step > run.end) return cards[0].deviceId;
  const request = run.requests.find((r) => r.id === selected);
  const frame = "budget" in run ? prefillAt(run, step) : scheduleAt(run, step);
  const attempt =
    request?.kind === "rejected" && request.arrivalStep <= step
      ? request.attempt
      : frame.waiting.find((w) => w.id === selected)?.attempt;
  return (
    (attempt && cardBills(timeline.origin, attempt)?.find((c) => c.remaining < 0)?.deviceId) ||
    cards[0].deviceId
  );
}
export function SchedulingCards({
  timeline,
  step,
  phase,
  selected,
  device,
  side,
  choose,
  select,
  jump,
  onSide,
  locate,
}: Props) {
  const { origin } = timeline;
  const cards = origin.cards;
  const batch = "fixed" in timeline;
  const coverage = React.useMemo(
    () => (!batch && cards ? bindKvCoverage(timeline) : null),
    [timeline, batch, cards],
  );
  if (!cards) return null;
  const focused = device || defaultDevice(timeline, step, selected, side);
  const limit = Math.min(...cards.map((c) => c.maxSlots));
  const sides = batch ? [timeline.fixed, timeline.continuous] : [timeline.whole, timeline.chunked];
  return (
    <section
      data-testid="scheduling-cards"
      data-observation-side={side}
      data-observation-device={focused}
      style={{ minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}
    >
      <h4>
        逐卡资源 · {cards.length} 张 · 步 {step}
      </h4>
      <p>
        全局槽上限 {n(limit)} · 先达上限{" "}
        {cards
          .filter((c) => c.maxSlots === limit)
          .map((c) => c.deviceId)
          .join("、")}{" "}
        · 总量仅作参考，余量按最小单卡值判定
      </p>
      {cards.map((c) => (
        <button
          style={{ whiteSpace: "normal", maxWidth: "100%", overflowWrap: "anywhere" }}
          type="button"
          key={c.deviceId}
          aria-pressed={focused === c.deviceId}
          onClick={() => choose(c.deviceId)}
        >
          {c.name} · {c.deviceId}
        </button>
      ))}
      {sides.map((run, index) => {
        const label = batch
          ? ["固定批次", "连续补位"][index]
          : timeline.chunked.reuse
            ? ["冷态", "复用"][index]
            : ["整段", "分块"][index];
        if (!run || step > run.end)
          return (
            <p key={label}>
              {label} · {run ? "已结束" : "不适用"}
            </p>
          );
        const frame = batch
          ? scheduleAt(index ? timeline.continuous : timeline.fixed, step)
          : prefillAt(index ? timeline.chunked : timeline.whole!, step);
        const point = (index ? coverage?.chunked : coverage?.whole)?.at(step)[phase];
        const request = run.requests.find((r) => r.id === selected);
        const attempt =
          request?.kind === "rejected" && step >= request.arrivalStep
            ? request.attempt
            : frame.waiting.find((w) => w.id === selected)?.attempt;
        const actual = cardBills(
          origin,
          { weights: frame.bill.weights, slots: point?.reserved ?? frame.bill.slots },
          point,
        )!;
        const trial = attempt ? cardBills(origin, attempt) : null;
        const stats = memoryStats(origin, run);
        const first = stats.intervals.find((r) => r.id === selected) ?? stats.intervals[0];
        const peak = run.summary.peak;
        const focus = focused;
        return (
          <article key={label} onClickCapture={() => onSide?.(index === 0 ? "left" : "right")}>
            <strong>
              {label} · 显存阻塞 {stats.blocked} 步
            </strong>
            {request && (
              <button
                type="button"
                onClick={() =>
                  jump(request.kind === "completed" ? request.start : request.arrivalStep)
                }
              >
                {selected} · {request.kind === "completed" ? "准入" : "拒绝"}{" "}
                {request.kind === "completed" ? request.start : request.arrivalStep}
              </button>
            )}
            {first && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    select(first.id);
                    choose(first.trial.find((c) => c.remaining < 0)?.deviceId ?? "");
                    jump(first.start);
                  }}
                >
                  {first.id} 阻塞 [{first.start}, {first.end})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    select(first.id);
                    jump(first.end);
                  }}
                >
                  区间结束
                </button>
              </>
            )}
            {peak ? (
              <button type="button" onClick={() => jump(peak.step)}>
                首次峰值 · {peak.step}
              </button>
            ) : (
              " 无驻留峰值"
            )}
            {trial && trial.some((t) => t.remaining < 0) && (
              <p className="warn">
                {selected} · {request?.kind === "rejected" ? "单条拒绝" : "加入后不足"} ·{" "}
                {trial
                  .filter((t) => t.remaining < 0)
                  .map((t) => t.deviceId + " 缺 " + n(-t.remaining) + " B")
                  .join("、")}
              </p>
            )}
            {!batch && !point ? (
              <p>此步无该观察点</p>
            ) : (
              <div
                className="schedule-scroll scheduling-ledger"
                aria-label={label + "逐卡资源，左右滚动查看明细"}
                role="region"
                tabIndex={0}
              >
                <table style={{ whiteSpace: "nowrap" }}>
                  <caption>
                    当前驻留 · B {trial ? " / " + selected + " 试算（未提交）" : ""}
                  </caption>
                  <thead>
                    <tr>
                      {[
                        "设备 / 层",
                        "权重",
                        "KV",
                        "需求",
                        "预算",
                        "余量",
                        "试算需求",
                        "试算余量",
                        "试算增量",
                        "已写 / 触页未写 / 未触及",
                        "峰值",
                        "阻塞步数",
                      ].map((t) => (
                        <th key={t}>{t}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {actual.map((a, i) => {
                      const c = cards[i],
                        t = trial?.[i];
                      return (
                        <tr
                          key={c.deviceId}
                          aria-current={focus === c.deviceId}
                          data-device={c.deviceId}
                          data-required={a.required}
                          data-trial-margin={t?.remaining}
                          data-kv={a.cache}
                          data-written={a.written}
                        >
                          <th>
                            {focus === c.deviceId ? "▶ " : ""}
                            {c.deviceId} · {c.firstLayer}–{c.lastLayer}{" "}
                            {locate && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  choose(c.deviceId);
                                  locate(c.deviceId, e.currentTarget);
                                }}
                              >
                                定位设备
                              </button>
                            )}
                          </th>
                          <td>{n(a.weights)}</td>
                          <td>{n(a.cache)}</td>
                          <td>{n(a.required)}</td>
                          <td>{n(c.availableBytes)}</td>
                          <td>{n(a.remaining)}</td>
                          <td>{t ? n(t.required) : "—"}</td>
                          <td className={t && t.remaining < 0 ? "warn" : undefined}>
                            {t
                              ? t.remaining < 0
                                ? "缺 " + n(-t.remaining) + " B"
                                : n(t.remaining)
                              : "—"}
                          </td>
                          <td>
                            {t && request?.kind !== "rejected" ? n(t.required - a.required) : "—"}
                          </td>
                          <td>
                            {point
                              ? [a.written, a.gaps, a.untouched].map((x) => n(x!)).join(" / ")
                              : "—"}
                          </td>
                          <td>{peak ? n(c.weightBytes + c.perSlot * peak.bill.slots) : "—"}</td>
                          <td>{stats.cards[i].blocked}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
