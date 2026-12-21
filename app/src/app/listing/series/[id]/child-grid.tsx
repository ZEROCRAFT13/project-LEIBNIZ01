"use client";

import { useMemo, useState, useTransition } from "react";
import { Tag } from "@/components/ui";
import type { PricedChild } from "@/lib/listing/pricing";
import { addChildrenAction, childAdjAction, childPartAction, childrenEnabledAction, childSkuAction, deleteChildrenAction } from "../../edit-actions";
import { MarginAllMenu, MarginMenu } from "../../margin-menu";
import { AckButton, PriceCell } from "../../price-forms";

// 子の構成と売価の表（前の出品台帳と同じく、表の中でそのまま直す・行を選んでまとめて操作する）

type Axis = { id: number; key: string; name: string; categoryKey: string };
type Part = { id: number; key: string; name: string; active: boolean };
type Msg = { ok: boolean; message: string } | null;

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);
const btn = "inline-flex min-h-8 items-center rounded-md border border-stone-300 bg-white px-2.5 text-xs font-medium hover:border-stone-500 disabled:opacity-50";
// 右端に止める列（原価・売価・利益・状態）。部品の列だけ横に流す。狭い画面では止めない
const stk = "xl:sticky bg-white";

function rangesOf(kids: PricedChild[]) {
  const live = kids.filter((c) => c.enabled && !c.excluded);
  return (kids[0]?.options ?? []).map((o) => {
    const ps = live.map((c) => c.options.find((x) => x.pct === o.pct)?.price ?? null).filter((p): p is number => p !== null);
    return { pct: o.pct, lo: ps.length ? Math.min(...ps) : null, hi: ps.length ? Math.max(...ps) : null, count: ps.length };
  });
}

function InlineText({ value, placeholder, onSave, mono, width = "w-48", label }: { value: string; placeholder?: string; onSave: (v: string) => Promise<Msg>; mono?: boolean; width?: string; label: string }) {
  const [text, setText] = useState(value);
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const save = () => {
    if (text === value) return;
    start(async () => {
      const r = await onSave(text);
      setMsg(r?.ok ? null : r);
      if (!r?.ok) setText(value);
    });
  };
  return (
    <span className="flex flex-col">
      <input
        value={text}
        aria-label={label}
        placeholder={placeholder}
        disabled={pending}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        className={`${width} rounded border border-transparent bg-transparent px-1.5 py-1 text-xs hover:border-stone-300 focus:border-stone-400 focus:bg-white ${mono ? "font-mono" : ""}`}
      />
      {msg && <span role="alert" className="text-[11px] text-[#8a1c12]">{msg.message}</span>}
    </span>
  );
}

function PartSelect({ childId, axis, parts, current }: { childId: number; axis: Axis; parts: Part[]; current: { partId: number; qty: number } | undefined }) {
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <span className="flex flex-col">
      <select
        aria-label={axis.name}
        value={current?.partId ?? ""}
        disabled={pending}
        onChange={(e) => {
          const pid = Number(e.target.value);
          if (!pid) return;
          start(async () => {
            const r = await childPartAction(childId, axis.id, pid, current?.qty ?? 1);
            setMsg(r.ok ? null : r);
          });
        }}
        className={`max-w-56 rounded border bg-transparent px-1 py-1 text-xs hover:border-stone-300 ${current ? "border-transparent" : "border-[#c0392b] bg-[#fbe1de]"}`}
      >
        {!current && <option value="">未設定</option>}
        {parts.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {!p.active ? "（使わない）" : ""}
          </option>
        ))}
      </select>
      {msg && <span role="alert" className="text-[11px] text-[#8a1c12]">{msg.message}</span>}
    </span>
  );
}

export function ChildGrid({
  seriesId,
  targetPct,
  kids,
  axes,
  partsByCat,
  sel,
}: {
  seriesId: number;
  targetPct: number;
  kids: PricedChild[];
  axes: Axis[];
  partsByCat: Record<string, Part[]>;
  sel: Record<number, Record<number, { partId: number; qty: number }>>;
}) {
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const [filter, setFilter] = useState<"all" | "on" | "off" | "issue">("all");
  const shown = useMemo(
    () => kids.filter((c) => (filter === "on" ? c.enabled : filter === "off" ? !c.enabled : filter === "issue" ? c.issues.length > 0 : true)),
    [kids, filter],
  );
  const pickedIds = [...picked].filter((id) => kids.some((c) => c.id === id));
  const allShown = shown.length > 0 && shown.every((c) => picked.has(c.id));
  const toggle = (id: number) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const run = (f: () => Promise<Msg>) =>
    start(async () => {
      const r = await f();
      setMsg(r);
      if (r?.ok) setPicked(new Set());
    });
  const selRanges = rangesOf(kids.filter((c) => picked.has(c.id)));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        {(
          [
            ["all", `すべて ${kids.length}`],
            ["on", `出品する ${kids.filter((c) => c.enabled).length}`],
            ["off", `出品しない ${kids.filter((c) => !c.enabled).length}`],
            ["issue", `直すもの・注意 ${kids.filter((c) => c.issues.length > 0).length}`],
          ] as const
        ).map(([k, l]) => (
          <button
            key={k}
            type="button"
            aria-pressed={filter === k}
            onClick={() => setFilter(k)}
            className={`rounded-full border px-3 py-1 text-xs ${filter === k ? "border-[#1f4fd1] bg-[#1f4fd1] font-semibold text-white" : "border-stone-300 bg-white"}`}
          >
            {l}
          </button>
        ))}
      </div>

      {pickedIds.length > 0 && (
        <div className="mx-5 flex flex-wrap items-center gap-2 rounded-lg bg-[#e7edfc] px-3 py-2 text-sm">
          <b>{pickedIds.length} 件を選んでいます</b>
          <button type="button" className={btn} disabled={pending} onClick={() => run(() => childrenEnabledAction(seriesId, pickedIds, true))}>
            出品する
          </button>
          <button type="button" className={btn} disabled={pending} onClick={() => run(() => childrenEnabledAction(seriesId, pickedIds, false))}>
            出品しない
          </button>
          <MarginAllMenu seriesId={seriesId} targetPct={targetPct} ranges={selRanges} childIds={pickedIds} label="売価を利益率で" title={`選んだ ${pickedIds.length} 件の売価をまとめて変える`} />
          <button
            type="button"
            className={`${btn} text-[#8a1c12]`}
            disabled={pending}
            onClick={() => {
              if (window.confirm(`選んだ ${pickedIds.length} 件を消します（機種を作った・Amazon に登録済みのものは消さずに「出品しない」にします）。よろしいですか？`))
                run(() => deleteChildrenAction(seriesId, pickedIds));
            }}
          >
            消す
          </button>
          <button type="button" className="ml-auto text-xs text-stone-600 underline" onClick={() => setPicked(new Set())}>
            選ぶのをやめる
          </button>
        </div>
      )}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`px-5 text-sm ${msg.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {msg.message}
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[64rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="w-10 pl-5">
                <input
                  type="checkbox"
                  aria-label="表示中をすべて選ぶ"
                  checked={allShown}
                  onChange={() => setPicked(allShown ? new Set() : new Set(shown.map((c) => c.id)))}
                />
              </th>
              <th className="py-2 pr-3 font-medium">出品</th>
              <th className="py-2 pr-3 font-medium">SKU</th>
              {axes.map((a) => (
                <th key={a.id} className="py-2 pr-3 font-medium">
                  {a.name}
                </th>
              ))}
              <th className="py-2 pr-3 text-right font-medium">原価の調整</th>
              <th className={`${stk} z-10 w-28 min-w-28 py-2 pr-3 text-right font-medium xl:right-[29rem] xl:shadow-[-10px_0_8px_-8px_rgba(0,0,0,0.16)]`}>見込み原価</th>
              <th className={`${stk} z-10 w-40 min-w-40 py-2 pr-3 text-right font-medium xl:right-[19rem]`}>売価（税込）</th>
              <th className={`${stk} z-10 w-36 min-w-36 py-2 pr-3 text-right font-medium xl:right-40`}>
                <MarginAllMenu seriesId={seriesId} targetPct={targetPct} ranges={rangesOf(kids)} />
              </th>
              <th className={`${stk} z-10 w-40 min-w-40 py-2 pr-5 font-medium xl:right-0`}>状態</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} className={`border-b border-stone-100 align-top last:border-0 ${picked.has(c.id) ? "bg-[#f3f6fe]" : ""} ${c.enabled ? "" : "text-stone-400"}`}>
                <td className="pl-5 pt-2.5">
                  <input type="checkbox" aria-label={`${c.sku || "SKU 未設定"} を選ぶ`} checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
                </td>
                <td className="py-2 pr-3">
                  <input
                    type="checkbox"
                    aria-label="出品する"
                    checked={c.enabled}
                    disabled={pending}
                    onChange={(e) => run(() => childrenEnabledAction(seriesId, [c.id], e.target.checked))}
                  />
                </td>
                <td className="py-1.5 pr-3">
                  <InlineText value={c.sku} placeholder="（型から作る）" mono label="セラー SKU" onSave={(v) => childSkuAction(c.id, v)} />
                  {c.asin && <span className="block px-1.5 font-mono text-[11px] text-stone-500">{c.asin}</span>}
                </td>
                {axes.map((a) => (
                  <td key={a.id} className="py-1.5 pr-3">
                    <PartSelect childId={c.id} axis={a} parts={partsByCat[a.categoryKey] ?? []} current={sel[c.id]?.[a.id]} />
                  </td>
                ))}
                <td className="py-1.5 pr-3 text-right">
                  <InlineText value={c.adj ? String(c.adj) : ""} placeholder="0" width="w-24 text-right" mono label="原価の調整（円）" onSave={(v) => childAdjAction(c.id, v)} />
                </td>
                <td className={`${stk} whitespace-nowrap py-2 pr-3 text-right font-mono text-xs xl:right-[29rem] xl:shadow-[-10px_0_8px_-8px_rgba(0,0,0,0.16)]`}>
                  <details>
                    <summary className="cursor-pointer list-none">{yen(c.base)}</summary>
                    <div className="mt-1 flex flex-col items-end gap-0.5 text-[11px] text-stone-600">
                      {c.lines.map((l, i) => (
                        <span key={i}>
                          {l.label}
                          {l.name && `：${l.name}`}
                          {l.qty > 1 && ` ×${l.qty}`} {l.unit === null ? "単価なし" : yen(l.amount)}
                        </span>
                      ))}
                      <span>損益分岐 {c.ev.breakEven === null ? "—" : yen(c.ev.breakEven)}</span>
                    </div>
                  </details>
                </td>
                <td className={`${stk} py-2 pr-3 xl:right-[19rem]`}>
                  {c.enabled ? <PriceCell childId={c.id} price={c.price} suggested={c.suggested} /> : <span className="block text-right font-mono text-xs">{yen(c.price)}</span>}
                </td>
                <td className={`${stk} whitespace-nowrap py-2 pr-3 xl:right-40`}>
                  <MarginMenu seriesId={seriesId} childId={c.id} price={c.price} profit={c.ev.profit} margin={c.ev.margin} targetPct={targetPct} options={c.options} disabled={!c.enabled || c.excluded} />
                </td>
                <td className={`${stk} py-2 pr-5 text-xs xl:right-0`}>
                  <span className="flex flex-wrap gap-1">
                    {c.live && <Tag tone="green">登録済み</Tag>}
                    {!c.enabled && <Tag>出品しない</Tag>}
                    {c.excluded && <Tag tone="amber">組み合わせ不可</Tag>}
                    {c.linkedCode && <Tag tone="blue">機種 {c.linkedCode}</Tag>}
                  </span>
                  {c.issues.map((i) => (
                    <span key={i.code + i.message} className={`mt-1 block ${i.level === "error" ? "text-[#8a1c12]" : "text-[#7a2e05]"}`}>
                      {i.message}
                      {(i.code === "loss" || i.code === "jump") && <AckButton childId={c.id} kind={i.code} />}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <AddCombos seriesId={seriesId} axes={axes} partsByCat={partsByCat} />
    </div>
  );
}

/** 項目ごとに部品を選んで、組み合わせをまとめて作る（今ある組み合わせ・ルールで作らないものは飛ばす） */
function AddCombos({ seriesId, axes, partsByCat }: { seriesId: number; axes: Axis[]; partsByCat: Record<string, Part[]> }) {
  const [open, setOpen] = useState(false);
  const [picks, setPicks] = useState<Record<number, Set<number>>>({});
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const count = axes.reduce((t, a) => t * (picks[a.id]?.size ?? 0), axes.length ? 1 : 0);
  if (axes.length === 0) return <p className="px-5 pb-4 text-sm text-stone-600">構成を作るには、「シリーズの設定」のタブでバリエーション項目を足してください。</p>;
  return (
    <div className="mx-5 mb-4 flex flex-col gap-3 rounded-lg border border-stone-300 bg-stone-50 px-4 py-3">
      <button type="button" onClick={() => setOpen((o) => !o)} className="self-start text-sm font-bold">
        {open ? "▾" : "▸"} 構成をまとめて足す
      </button>
      {open && (
        <>
          {axes.map((a) => (
            <div key={a.id} className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-stone-600">{a.name}</span>
              <div className="flex flex-wrap gap-1.5">
                {(partsByCat[a.categoryKey] ?? [])
                  .filter((p) => p.active)
                  .map((p) => {
                    const on = picks[a.id]?.has(p.id) ?? false;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          setPicks((x) => {
                            const s = new Set(x[a.id] ?? []);
                            if (on) s.delete(p.id);
                            else s.add(p.id);
                            return { ...x, [a.id]: s };
                          })
                        }
                        className={`rounded-full border px-3 py-1 text-xs ${on ? "border-[#1f4fd1] bg-[#1f4fd1] font-semibold text-white" : "border-stone-300 bg-white"}`}
                      >
                        {p.name}
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={pending || count === 0}
              onClick={() =>
                start(async () => {
                  const r = await addChildrenAction(seriesId, axes.map((a) => ({ axisId: a.id, partIds: [...(picks[a.id] ?? [])] })));
                  setMsg(r);
                  if (r.ok) setPicks({});
                })
              }
              className="inline-flex min-h-9 items-center rounded-md border border-[#1f4fd1] bg-[#1f4fd1] px-3.5 text-sm font-medium text-white disabled:opacity-50"
            >
              組み合わせを作る（{count} 通り）
            </button>
            <span className="text-xs text-stone-600">今ある組み合わせと、ルールで「作らない」にしたものは飛ばします。</span>
          </div>
          {msg && (
            <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
              {msg.message}
            </p>
          )}
        </>
      )}
    </div>
  );
}
