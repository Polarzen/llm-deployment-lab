import React, { useMemo, useState } from "react";
import { tensorDemo, tensorDemoPreset } from "../src/tensor-ring.ts";

type Operation = "all-reduce" | "reduce-scatter" | "all-gather";
const sample = (p: number, op: Operation) =>
  Array.from({ length: p }, (_, i) => {
    if (op === "all-gather") return p === 2 ? ["1 2", "10 12"][i] : String(i + 1);
    return p === 2
      ? ["1 2 3 4", "10 11 12 13"][i]
      : Array.from({ length: 4 }, (_, j) => i * 4 + j + 1).join(" ");
  });

export function TensorDemo() {
  const [op, setOp] = useState<Operation>("all-reduce"),
    [rows, setRows] = useState(["1 2 3 4", "10 20 30 40"]);
  const [preset, setPreset] = useState(true),
    [position, setPosition] = useState(0);
  const p = rows.length;
  function reset(operation: Operation, count: number, fixed = false) {
    setOp(operation);
    setPosition(0);
    setPreset(fixed);
    setRows(fixed ? ["1 2 3 4", "10 20 30 40"] : sample(count, operation));
  }
  const trace = useMemo(() => {
    try {
      const inputs = rows.map((row, i) => {
        const parts = row.trim().split(/[\s,，]+/);
        if (parts.some((x) => !/^[-]?\d+$/.test(x)))
          throw Error("Rank " + i + " 请输入以空格或逗号分隔的整数");
        return parts.map(Number);
      });
      const result = preset && op !== "all-gather" ? tensorDemoPreset(op) : tensorDemo(op, inputs);
      const expected =
        op === "all-gather"
          ? inputs.flat()
          : inputs[0].map((_, j) => inputs.reduce((sum, v) => sum + v[j], 0));
      const correct = result.output.every((out, i) =>
        out.every((v, j) => v === expected[op === "reduce-scatter" ? i * out.length + j : j]),
      );
      return { result, expected, correct };
    } catch (e) {
      return { error: String(e instanceof Error ? e.message : e) };
    }
  }, [rows, preset, op]);
  const result = trace.result;
  const round = result?.rounds[Math.max(0, position - 1)];
  const cells = position === 0 ? round?.before : round?.after;
  const size = (cells?.[0].length ?? 0) / p;
  const max = result?.rounds.length ?? 0;
  const [block, setBlock] = useState(0);
  const selected = block % p;
  return (
    <section className="tp-demo" data-testid="tensor-demo-panel">
      <div className="tp-line">
        <h2>集合通信演示</h2>
        <select
          aria-label="集合操作"
          value={op}
          onChange={(e) =>
            reset(e.target.value as Operation, p, preset && e.target.value !== "all-gather")
          }
        >
          <option value="all-reduce">All-Reduce · 全组求和</option>
          <option value="reduce-scatter">Reduce-Scatter · 分块求和</option>
          <option value="all-gather">All-Gather · 按序拼接</option>
        </select>
        <button onClick={() => reset("all-reduce", 2, true)}>TP02 双卡原例</button>
        <button onClick={() => reset(op, 2)}>双卡编辑</button>
        <button onClick={() => reset(op, 4)}>四卡编辑</button>
      </div>
      <p>
        {preset
          ? "固定示例保留原题的 10、20、30、40。切换到编辑模式可自定义输入。"
          : "每个元素填 −16 至 16 的整数，用空格分隔。完整向量长度为 4、8 或 16。"}{" "}
        {op === "all-gather"
          ? "每个 Rank 输入一个自有块，按编号拼接。"
          : "每个 Rank 输入等长向量，相同位置的元素相加。"}
      </p>
      <div className="tp-inputs">
        {rows.map((row, i) => (
          <label key={i}>
            Rank {i}
            <input
              aria-label={"Rank " + i + " 向量"}
              readOnly={preset}
              value={row}
              onChange={(e) => {
                setPosition(0);
                setRows(rows.map((r, k) => (i === k ? e.target.value : r)));
              }}
            />
          </label>
        ))}
      </div>
      {trace.error && <p role="alert">{trace.error}</p>}
      {result && round && cells && (
        <>
          <div className="tp-line tp-steps">
            <button onClick={() => setPosition(0)}>重置</button>
            <button
              data-testid="tensor-prev"
              disabled={!position}
              onClick={() => setPosition(position - 1)}
            >
              上一步
            </button>
            <button
              data-testid="tensor-next"
              className="tp-action"
              disabled={position >= max}
              onClick={() => setPosition(position + 1)}
            >
              下一步
            </button>
            <strong aria-live="polite">
              {position} / {max}　
              {position === 0
                ? "初始向量"
                : (round.phase === "reduce-scatter" ? "分块求和" : "按序收集") +
                  " · 第 " +
                  (round.round + 1) +
                  " 轮"}
            </strong>
            <span>
              每块 {size * 2} B · 累计发送 {position * size * 2 * p} B
            </span>
          </div>
          <div className="tp-progress">
            {result.rounds.map((r, i) => (
              <button
                key={i}
                className={i < position ? "done" : ""}
                aria-pressed={position === i + 1}
                onClick={() => setPosition(i + 1)}
              >
                {r.phase === "reduce-scatter" ? "归约" : "收集"} {r.round + 1}
              </button>
            ))}
          </div>
          <div className="tp-table-scroll">
            <table className="tp-grid">
              <thead>
                <tr>
                  <th>持有者</th>
                  {cells.map((_, j) => (
                    <th key={j}>
                      <button aria-pressed={selected === j} onClick={() => setBlock(j)}>
                        块 {j}
                      </button>
                    </th>
                  ))}
                  <th>{position ? "本轮发送 → 接收方" : "相邻成员"}</th>
                </tr>
              </thead>
              <tbody>
                {cells.map((v, i) => (
                  <tr key={i}>
                    <th>Rank {i}</th>
                    {cells.map((_, j) => {
                      const sources = position
                        ? round.contributors[i][j]
                        : op === "all-gather" && i !== j
                          ? []
                          : [i];
                      const values = v.slice(j * size, (j + 1) * size);
                      return (
                        <td key={j} className={selected === j ? "marked" : ""}>
                          <b>{sources.length ? values.join(" · ") : "—"}</b>
                          <small>
                            {sources.length ? "来自 R" + sources.join(" + R") : "尚未收到"}
                          </small>
                        </td>
                      );
                    })}
                    <td>
                      {position && (
                        <>
                          块 {round.blocks[i]}　[
                          {round.before[i]
                            .slice(round.blocks[i] * size, (round.blocks[i] + 1) * size)
                            .join(", ")}
                          ]{" "}
                        </>
                      )}
                      → R{(i + 1) % p}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tp-explain">
            <strong>跟踪块 {selected}</strong>
            {position === 0 ? (
              <p>选择块号，再单步执行。每轮开始时先冻结所有发送块，收到的内容只能在下一轮转发。</p>
            ) : (
              round.blocks.map((b, i) => {
                if (b !== selected) return null;
                const receiver = (i + 1) % p;
                const show = (v: number[]) =>
                  "[" + v.slice(b * size, (b + 1) * size).join(", ") + "]";
                return (
                  <p key={i}>
                    R{i} → R{receiver}　
                    {round.phase === "reduce-scatter" ? show(round.before[receiver]) + " + " : ""}
                    {show(round.before[i])} → {show(round.after[receiver])}。
                    {round.phase === "all-gather"
                      ? "本轮复制已归约的值，不重复求和。"
                      : "本轮相加后写回接收方。"}
                  </p>
                );
              })
            )}
          </div>
          {position === max && (
            <div className="tp-output" data-testid="tensor-demo-output">
              <strong>{trace.correct ? "直接计算核对一致" : "结果不一致"}</strong>
              {result.output.map((values, i) => (
                <span key={i}>
                  Rank {i}　[{values.join(", ")}]
                </span>
              ))}
              <span>参考向量　[{trace.expected.join(", ")}]</span>
              {op === "reduce-scatter" && (
                <button
                  onClick={() => {
                    setOp("all-reduce");
                    setPosition(p - 1);
                  }}
                >
                  保留归约结果，继续 All-Gather
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
