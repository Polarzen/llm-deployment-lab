import React, { useId, useState } from "react";
import type { ReactNode } from "react";

const number = new Intl.NumberFormat("en-US");
export const fmt = (value: number | bigint) => number.format(value);
export const signed = (value: number | bigint) => value > 0 ? `+${fmt(value)}` : value < 0 ? `−${fmt(-value)}` : fmt(value);

function CopyNumber({raw}: {raw: string}) {
  const [status, setStatus] = useState("");
  return <>
    <button type="button" className="wm-copy" aria-label={`复制 ${raw}`} onClick={async () => {
      try {
        await navigator.clipboard.writeText(raw);
        setStatus("已复制");
      } catch {
        setStatus("复制失败");
      }
    }}>复制</button>
    <span role="status" className="wm-copy-status">{status}</span>
  </>;
}

export function Exact({value, sign}: {value: number | bigint; sign?: boolean}) {
  const raw = value.toString();
  return <span className="wm-number">
    <data value={raw} title={raw}>{sign ? signed(value) : fmt(value)}</data>
    {raw.length >= 10 && <CopyNumber key={raw} raw={raw}/>}
  </span>;
}

export function Facts({items}: {items: ReadonlyArray<readonly [string, ReactNode]>}) {
  return <dl className="wm-facts">{items.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>;
}

export function Table({label, columns, children, testId}: {label: string; columns: string[]; children: ReactNode; testId?: string}) {
  return <div className="wm-scroll" role="region" aria-label={label} tabIndex={0}>
    <table aria-label={label} data-testid={testId}>
      <thead><tr>{columns.map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

export function IntegerField({label, initial, min = 0n, max, testId, buttonId, apply}: {
  label: string; initial: bigint; min?: bigint; max: bigint; testId: string; buttonId?: string; apply: (value: bigint) => void;
}) {
  const id = useId();
  const [edit, setEdit] = useState<{ initial: bigint; raw: string } | null>(null);
  const [invalid, setInvalid] = useState<bigint | null>(null);
  const raw = edit?.initial === initial ? edit.raw : initial.toString();
  const error = invalid === initial;
  const submit = () => {
    const cleaned = raw.trim();
    const value = /^\d{1,40}$/.test(cleaned) ? BigInt(cleaned) : null;
    if (value === null || value < min || value > max) {
      setInvalid(initial);
      return;
    }
    setInvalid(null);
    setEdit(null);
    apply(value);
  };
  return <div className="wm-stack">
    <div className="wm-controls"><label>{label}
      <input type="text" inputMode="numeric" data-testid={testId} value={raw} maxLength={40}
        aria-invalid={error} aria-describedby={error ? id : undefined}
        onChange={event => { setEdit({initial, raw: event.target.value}); setInvalid(null); }}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          submit();
        }}/>
    </label><button type="button" data-testid={buttonId} onClick={submit}>跳转</button></div>
    {error && <p role="alert" id={id}>请输入 {fmt(min)} 至 {fmt(max)} 的整数。</p>}
  </div>;
}
