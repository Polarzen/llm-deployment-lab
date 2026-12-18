import { frameworkKv } from "./inference-frameworks.ts";
import { type PrefillComparison, type PrefillRun, prefillAt } from "./prefill-scheduling.ts";

export const kvCoverageRule = "kv-coverage-v1";
export type KvObservation = "start" | "write" | "release";
type Row = {
  id: string;
  input: number;
  output: number;
  positions: number;
  reserved: number;
  hit?: number;
};
type Counts = { reserved: number; written: number; touched: number };
type Point = { slots: number; bytes: number; boundary: number; interval: number };
const exact = (x: number) => {
  if (!Number.isSafeInteger(x) || x < 0)
    throw new Error("KV coverage is outside the integer domain");
  return x;
};

export function bindKvCoverage(comparison: PrefillComparison) {
  const { origin } = comparison;
  const unit = frameworkKv(origin.engine, { context: 1, parallel: 1 }, origin.model);
  const granularity = unit.slots;
  const perSlot = unit.bytesPerTokenPerSequence;
  const eligible = Math.floor(comparison.prefix / granularity) * granularity;
  const align = (count: number) => Math.ceil(count / granularity) * granularity;
  const bytes = (slots: number) => exact(slots * perSlot);

  const observe = (rows: readonly Row[], retained = 0) => {
    const publicReserved = rows.length ? eligible : retained;
    const activeShared = Math.max(0, ...rows.map((row) => Math.min(row.positions, eligible)));
    const shared = Math.max(retained, activeShared);
    const publicTouched = align(shared);
    const details = rows.map((row) => {
      const sharedWritten = Math.min(row.positions, eligible);
      const privateWritten = row.positions - sharedWritten;
      const privateReserved = row.reserved - eligible;
      const privateTouched = align(privateWritten);
      if (row.positions < 0 || privateTouched > privateReserved) throw new Error("Invalid KV row");
      return {
        ...row,
        sharedWritten,
        privateWritten,
        privateReserved,
        privateTouched,
        pages: align(row.positions) / granularity,
      };
    });
    const reserved = exact(publicReserved + details.reduce((s, r) => s + r.privateReserved, 0));
    const written = exact(shared + details.reduce((s, r) => s + r.privateWritten, 0));
    const touched = exact(publicTouched + details.reduce((s, r) => s + r.privateTouched, 0));
    const working = exact(details.reduce((s, r) => s + r.positions, 0));
    if (written > touched || touched > reserved) throw new Error("KV coverage conservation");
    return {
      reserved,
      written,
      touched,
      working,
      duplicate: working - (written - shared + activeShared),
      retained,
      pageGaps: touched - written,
      untouched: reserved - touched,
      pages: touched / granularity,
      bytes: { reserved: bytes(reserved), written: bytes(written), touched: bytes(touched) },
      shared: { written: shared, touched: publicTouched, reserved: publicReserved },
      rows: details,
    };
  };

  function side(run: PrefillRun) {
    const outcomes = new Map(run.requests.map((row) => [row.id, row]));
    const rowsAt = (step: number) => {
      const current = prefillAt(run, step);
      const rows = current.active.map((row) => ({
        id: row.id,
        input: row.input,
        output: row.output,
        ...(row.hit ? { hit: row.hit } : {}),
        positions: exact((row.hit ?? 0) + row.input + Math.max(row.output - 1, 0)),
        reserved: run.reservations[row.id].slots,
      }));
      return { current, rows };
    };
    const at = (step: number) => {
      const { current, rows } = rowsAt(step);
      const start = observe(rows, current.retained);
      if (start.reserved !== current.bill.slots || start.bytes.reserved !== current.bill.cache)
        throw new Error("KV coverage differs from scheduling reservation");
      if (current.ended)
        return {
          step,
          start,
          write: null,
          release: null,
          done: [] as string[],
          admitted: [] as string[],
          cleared: 0,
          releasedWeights: 0,
          addedReservation: 0,
          waiting: current.waiting,
        };
      const allocations = new Map(current.allocations.map((x) => [x.id, x]));
      const wrote = rows.map((row) => {
        const outcome = outcomes.get(row.id);
        const work = allocations.get(row.id);
        if (!work || !outcome) throw new Error("Missing active KV source");
        const input = row.input + work.input;
        const output =
          row.output +
          work.decode +
          Number(row.output === 0 && input + (row.hit ?? 0) === outcome.inputTokens);
        const positions = exact(row.positions + work.input + work.decode);
        if (
          positions > outcome.inputTokens + outcome.outputTokens - 1 ||
          positions !== (row.hit ?? 0) + input + Math.max(output - 1, 0)
        )
          throw new Error("KV position mismatch");
        return { ...row, input, output, positions };
      });
      const next = prefillAt(run, step + 1);
      const retained = next.events.find((e) => e.kind === "publish")?.slots ?? current.retained;
      const write = observe(wrote, retained);
      const done = next.events.flatMap((e) => (e.kind === "complete" ? e.ids : []));
      const release = observe(
        wrote.filter((row) => !done.includes(row.id)),
        retained,
      );
      const event = next.events.find((e) => e.kind === "complete" && "after" in e);
      if (
        event &&
        "before" in event &&
        event.before.cache - event.after.cache !== write.bytes.reserved - release.bytes.reserved
      )
        throw new Error("KV release differs from scheduling ledger");
      const weights = next.events.find((e) => e.kind === "release-weights" && "after" in e);
      const clear = next.events.find((e) => e.kind === "clear-prefix");
      const cleared = clear ? clear.before.slots - clear.after.slots : 0;
      return {
        step,
        start,
        write,
        release,
        done,
        admitted: next.events.flatMap((e) => (e.kind === "admit" ? [e.id] : [])),
        releasedWeights:
          weights && "before" in weights ? weights.before.weights - weights.after.weights : 0,
        cleared,
        addedReservation: next.bill.slots - release.reserved + cleared,
        waiting: current.waiting,
      };
    };

    const metric = ["written", "touched"] as const;
    const firstAtLeast = (lo: number, hi: number, limit: number, value: (t: number) => number) => {
      while (lo < hi) {
        const m = lo + Math.floor((hi - lo) / 2);
        if (value(m) >= limit) hi = m;
        else lo = m + 1;
      }
      return lo;
    };
    const peaks: Record<keyof Counts, Point | null> = {
      reserved: null,
      written: null,
      touched: null,
    };
    const setPeak = (key: keyof Counts, slots: number, interval: number) => {
      peaks[key] = {
        slots,
        bytes: bytes(slots),
        interval,
        boundary: key === "reserved" ? interval : interval + 1,
      };
    };
    const series: { x: number; phase: number; values: Counts }[] = [];
    const add = (x: number, phase: number, values: Counts) =>
      series.push({
        x,
        phase,
        values: { reserved: values.reserved, written: values.written, touched: values.touched },
      });
    // Exact at every boundary for short experiments; bound additional visual samples for long ones.
    // Real scheduler boundaries (including the write/release extremes) are always retained.
    const samples = Math.min(320, Math.max(1, 480 - run.boundaries.length * 3));
    const stride = Math.max(1, Math.ceil(run.end / samples));
    for (const [i, a] of run.boundaries.entries()) {
      const start = at(a.step).start;
      add(a.step, 2, start);
      const end = run.boundaries[i + 1]?.step;
      if (end === undefined) continue;
      for (let t = (Math.floor(a.step / stride) + 1) * stride; t < end; t += stride)
        add(t, 2, at(t).start);
      const last = at(end - 1);
      if (start.reserved && (!peaks.reserved || start.reserved > peaks.reserved.slots))
        setPeak("reserved", start.reserved, a.step);
      if (last.write && last.release) {
        const write = last.write;
        for (const key of metric)
          if (write[key] > (peaks[key]?.slots ?? 0)) {
            const first = firstAtLeast(a.step, end - 1, write[key], (t) => at(t).write?.[key] ?? 0);
            setPeak(key, write[key], first);
          }
        add(end, 0, write);
        add(end, 1, last.release);
      }
    }

    // A selected row always grows inside its residence. Search interval edges, never tokens.
    const pageChange = (
      id: string,
      step: number,
      direction: -1 | 1,
      phase: KvObservation = "write",
    ) => {
      const row = outcomes.get(id);
      if (granularity === 1 || row?.kind !== "completed") return null;
      // Change positions are expressed as owning intervals; zero denotes the first write.
      const pages = (t: number, observation: KvObservation) =>
        at(t)[observation]?.rows.find((r) => r.id === id)?.pages ?? 0;
      const value = (t: number) => pages(t, "write");
      if (direction === 1) {
        const from = Math.max(row.start, step + Number(phase !== "start")),
          to = row.end - 1;
        if (from > to) return null;
        const threshold =
          (step < row.start ? 0 : phase === "start" ? pages(step, "start") : value(step)) + 1;
        return value(to) >= threshold ? firstAtLeast(from, to, threshold, value) : null;
      }
      const to = Math.min(row.end - 1, step - Number(phase !== "release"));
      if (to < row.start || !value(to)) return null;
      return firstAtLeast(row.start, to, value(to), value);
    };
    return { peaks, series, at, pageChange };
  }
  const whole = comparison.whole ? side(comparison.whole) : null;
  const chunked = side(comparison.chunked);
  const peakDelta = (key: keyof Counts) => {
    const a = whole?.peaks[key],
      b = chunked.peaks[key];
    return a && b ? b.bytes - a.bytes : null;
  };
  return { rule: kvCoverageRule, granularity, perSlot, eligible, whole, chunked, peakDelta };
}
