"use client";

import { useState, useTransition } from "react";
import type { EditData } from "@/lib/listing/edit";
import { addAxisAction, addRuleAction, deleteAxisAction, deleteRuleAction, renameAxisAction, setFixedAction, updateSeriesAction } from "../../../edit-actions";

// シリーズの設定を直す（前の出品台帳の「シリーズ」の設定と同じ中身）

type Msg = { ok: boolean; message: string } | null;
const input = "w-full rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm";
const btn = "inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3 text-sm font-medium hover:border-stone-500 disabled:opacity-50";
const primary = "inline-flex min-h-9 items-center rounded-md border border-[#1f4fd1] bg-[#1f4fd1] px-3.5 text-sm font-medium text-white disabled:opacity-50";

function Note({ m }: { m: Msg }) {
  if (!m) return null;
  return (
    <p role={m.ok ? "status" : "alert"} className={`text-sm ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {m.message}
    </p>
  );
}

const FIELDS: { k: keyof EditData["series"] & string; label: string; hint?: string; area?: boolean; mono?: boolean }[] = [
  { k: "name", label: "シリーズの名前" },
  { k: "code", label: "シリーズのコード", hint: "SKU の型の {シリーズコード}。空なら名前から作る", mono: true },
  { k: "parentSku", label: "親 SKU", hint: "空なら型から作る", mono: true },
  { k: "productType", label: "商品タイプ" },
  { k: "variationTheme", label: "バリエーションのテーマ" },
  { k: "warranty", label: "保証" },
  { k: "extraCost", label: "シリーズの原価の加算（円）", mono: true },
  { k: "defaultQty", label: "在庫ファイルの数（空なら設定どおり）", mono: true },
  { k: "titleTpl", label: "子のタイトルの型", area: true, mono: true },
  { k: "parentTitleTpl", label: "親のタイトルの型", area: true, mono: true },
  { k: "skuTpl", label: "SKU の型", mono: true },
];

export function SeriesFieldsForm({ s }: { s: EditData["series"] }) {
  const init = Object.fromEntries(FIELDS.map((f) => [f.k, s[f.k] === null || s[f.k] === undefined ? "" : String(s[f.k])]));
  const [v, setV] = useState<Record<string, string>>(init);
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const changed = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== init[k]));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => setM(await updateSeriesAction(s.id, changed)));
      }}
      className="grid gap-x-5 gap-y-3 px-5 py-4 md:grid-cols-2"
    >
      {FIELDS.map((f) => (
        <label key={f.k} className={`flex flex-col gap-1 text-sm ${f.area ? "md:col-span-2" : ""}`}>
          <span className="text-xs font-medium text-stone-600">{f.label}</span>
          {f.area ? (
            <textarea value={v[f.k]} onChange={(e) => setV({ ...v, [f.k]: e.target.value })} rows={2} className={`${input} font-mono text-xs`} />
          ) : (
            <input value={v[f.k]} onChange={(e) => setV({ ...v, [f.k]: e.target.value })} className={`${input} ${f.mono ? "font-mono" : ""}`} />
          )}
          {f.hint && <span className="text-xs text-stone-500">{f.hint}</span>}
        </label>
      ))}
      <div className="flex items-center gap-3 md:col-span-2">
        <button type="submit" disabled={pending || Object.keys(changed).length === 0} className={primary}>
          保存
        </button>
        <span className="text-xs text-stone-600">型で使える書き方は「タイトル・SKU・説明文」のタブに出ています。</span>
        <Note m={m} />
      </div>
    </form>
  );
}

export function AxesEditor({ seriesId, axes, categories, hasChildren }: { seriesId: number; axes: EditData["axes"]; categories: EditData["categories"]; hasChildren: boolean }) {
  const [name, setName] = useState("");
  const [cat, setCat] = useState("");
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const used = new Set(axes.map((a) => a.categoryKey));
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <p className="text-sm leading-6 text-stone-700">
        子ごとに選ぶ部品の種類（GPU・CPU など）。表の列になります。{hasChildren && "子の構成があるあいだは、項目を足す・外すことはできません（名前は変えられます）。"}
      </p>
      <ul className="flex flex-col gap-2">
        {axes.map((a) => (
          <AxisRow key={a.id} seriesId={seriesId} axis={a} catName={categories.find((c) => c.key === a.categoryKey)?.name ?? a.categoryKey} canDelete={!hasChildren} />
        ))}
        {axes.length === 0 && <li className="text-sm text-stone-600">まだありません。</li>}
      </ul>
      {!hasChildren && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-stone-600">項目の名前</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例：グラボ" className={`${input} w-48`} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-stone-600">部品の種類</span>
            <select value={cat} onChange={(e) => setCat(e.target.value)} className={`${input} w-48`}>
              <option value="">選ぶ</option>
              {categories
                .filter((c) => !used.has(c.key))
                .map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            disabled={pending || !name || !cat}
            onClick={() =>
              start(async () => {
                const r = await addAxisAction(seriesId, name, cat);
                setM(r);
                if (r.ok) {
                  setName("");
                  setCat("");
                }
              })
            }
            className={primary}
          >
            項目を足す
          </button>
        </div>
      )}
      <Note m={m} />
    </div>
  );
}

function AxisRow({ seriesId, axis, catName, canDelete }: { seriesId: number; axis: EditData["axes"][number]; catName: string; canDelete: boolean }) {
  const [name, setName] = useState(axis.name);
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <li className="flex flex-wrap items-center gap-2">
      <input value={name} onChange={(e) => setName(e.target.value)} aria-label="項目の名前" className={`${input} w-48`} />
      <span className="text-xs text-stone-600">種類：{catName}</span>
      <button type="button" className={btn} disabled={pending || name === axis.name} onClick={() => start(async () => setM(await renameAxisAction(seriesId, axis.id, name)))}>
        名前を保存
      </button>
      {canDelete && (
        <button type="button" className={`${btn} text-[#8a1c12]`} disabled={pending} onClick={() => start(async () => setM(await deleteAxisAction(seriesId, axis.id)))}>
          外す
        </button>
      )}
      <Note m={m} />
    </li>
  );
}

export function FixedEditor({ d }: { d: EditData }) {
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <p className="text-sm leading-6 text-stone-700">どの子にも入る部品（ケース・電源・OS など）。項目にした種類は、ここには出ません。</p>
      <table className="w-full max-w-3xl text-sm">
        <tbody>
          {d.slots.map((s) => (
            <FixedRow key={s.key} seriesId={d.series.id} slot={s} parts={d.partsByCat[s.categoryKey] ?? []} cur={d.fixed.find((f) => f.slotKey === s.key)} max={d.categories.find((c) => c.key === s.categoryKey)?.maxQty ?? 1} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FixedRow({ seriesId, slot, parts, cur, max }: { seriesId: number; slot: EditData["slots"][number]; parts: EditData["partsByCat"][string]; cur?: { partId: number; qty: number }; max: number }) {
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const save = (partId: number | null, qty: number) => start(async () => setM(await setFixedAction(seriesId, slot.key, partId, qty)));
  return (
    <tr className="border-b border-stone-100 last:border-0">
      <td className="w-40 py-1.5 pr-3 text-stone-700">{slot.label}</td>
      <td className="py-1.5 pr-3">
        <select value={cur?.partId ?? ""} disabled={pending} onChange={(e) => save(e.target.value ? Number(e.target.value) : null, cur?.qty ?? 1)} className={`${input} max-w-md`}>
          <option value="">（なし）</option>
          {parts.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {!p.active ? "（使わない）" : ""}
            </option>
          ))}
        </select>
      </td>
      <td className="w-24 py-1.5 pr-3">
        {cur && max > 1 && (
          <select value={cur.qty} disabled={pending} onChange={(e) => save(cur.partId, Number(e.target.value))} aria-label="数" className={input}>
            {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                ×{n}
              </option>
            ))}
          </select>
        )}
      </td>
      <td className="py-1.5">
        <Note m={m} />
      </td>
    </tr>
  );
}

const TYPE_LABEL = { exclude: "この組み合わせは作らない", cost: "原価に足す", slot: "枠の部品を差し替える" } as const;

export function RulesEditor({ d }: { d: EditData }) {
  const partName = new Map(Object.values(d.partsByCat).flat().map((p) => [p.key, p.name]));
  const axisName = new Map(d.axes.map((a) => [a.key, a.name]));
  const slotName = new Map(d.slots.map((s) => [s.key, s.label]));
  const [type, setType] = useState<"exclude" | "cost" | "slot">("exclude");
  const [conds, setConds] = useState<Record<string, string[]>>({});
  const [amount, setAmount] = useState("");
  const [label, setLabel] = useState("");
  const [slot, setSlot] = useState("");
  const [part, setPart] = useState("");
  const [qty, setQty] = useState(1);
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const slotCat = d.slots.find((s) => s.key === slot)?.categoryKey;
  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      <ul className="flex flex-col gap-2">
        {d.rules.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded bg-stone-100 px-2 py-0.5 text-xs">{TYPE_LABEL[r.type]}</span>
            <span>
              {r.conds.map((c) => `${axisName.get(c.axis) ?? c.axis}が ${c.parts.map((p) => partName.get(p) ?? p).join("・")}`).join(" かつ ")}
              {r.type === "cost" && ` → ${r.label} ${r.amount.toLocaleString("ja-JP")}円`}
              {r.type === "slot" && ` → ${slotName.get(r.slot ?? "") ?? r.slot} を ${partName.get(r.part ?? "") ?? r.part}${(r.qty ?? 1) > 1 ? ` ×${r.qty}` : ""}`}
            </span>
            <button type="button" className="text-xs text-[#8a1c12] underline" disabled={pending} onClick={() => start(async () => setM(await deleteRuleAction(d.series.id, r.key)))}>
              外す
            </button>
          </li>
        ))}
        {d.rules.length === 0 && <li className="text-sm text-stone-600">まだありません。</li>}
      </ul>
      <div className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-stone-50 px-4 py-3">
        <b className="text-sm">ルールを足す</b>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(TYPE_LABEL) as (keyof typeof TYPE_LABEL)[]).map((t) => (
            <button key={t} type="button" aria-pressed={type === t} onClick={() => setType(t)} className={`rounded-full border px-3 py-1 text-xs ${type === t ? "border-[#1f4fd1] bg-[#1f4fd1] font-semibold text-white" : "border-stone-300 bg-white"}`}>
              {TYPE_LABEL[t]}
            </button>
          ))}
        </div>
        <span className="text-xs text-stone-600">条件：選んだ項目がすべて、選んだ部品のどれかのとき（選ばない項目は問わない）</span>
        {d.axes.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-1.5">
            <span className="w-24 text-xs font-medium text-stone-600">{a.name}</span>
            {(d.partsByCat[a.categoryKey] ?? []).map((p) => {
              const on = conds[a.key]?.includes(p.key) ?? false;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setConds({ ...conds, [a.key]: on ? (conds[a.key] ?? []).filter((x) => x !== p.key) : [...(conds[a.key] ?? []), p.key] })}
                  className={`rounded-full border px-2.5 py-0.5 text-xs ${on ? "border-[#1f4fd1] bg-[#1f4fd1] text-white" : "border-stone-300 bg-white"}`}
                >
                  {p.name}
                </button>
              );
            })}
          </div>
        ))}
        {type === "cost" && (
          <div className="flex flex-wrap gap-2">
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="内訳の名前（例：補助電源）" className={`${input} w-56`} />
            <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="円（マイナスも可）" inputMode="numeric" className={`${input} w-40 font-mono`} />
          </div>
        )}
        {type === "slot" && (
          <div className="flex flex-wrap gap-2">
            <select value={slot} onChange={(e) => { setSlot(e.target.value); setPart(""); }} className={`${input} w-48`}>
              <option value="">枠を選ぶ</option>
              {d.slots.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <select value={part} onChange={(e) => setPart(e.target.value)} disabled={!slotCat} className={`${input} w-64`}>
              <option value="">差し替える部品</option>
              {(slotCat ? d.partsByCat[slotCat] ?? [] : []).map((p) => (
                <option key={p.id} value={p.key}>
                  {p.name}
                </option>
              ))}
            </select>
            <input type="number" min={1} max={9} value={qty} onChange={(e) => setQty(Number(e.target.value))} aria-label="数" className={`${input} w-20`} />
          </div>
        )}
        <div className="flex items-center gap-3">
          <button
            type="button"
            className={primary}
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await addRuleAction(d.series.id, { type, conds: Object.entries(conds).filter(([, v]) => v.length).map(([axis, parts]) => ({ axis, parts })), amount, label, slot, part, qty });
                setM(r);
                if (r.ok) {
                  setConds({});
                  setAmount("");
                  setLabel("");
                }
              })
            }
          >
            ルールを足す
          </button>
          <Note m={m} />
        </div>
      </div>
    </div>
  );
}
