"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { addPartAction, updatePartAction } from "../edit-actions";

// パーツ原価（前の出品台帳の「パーツ原価」と同じく、表の中で名前・コード・単価・使う／使わないを直し、部品を足す）

type Part = { id: number; name: string; code: string; estCost: number | null; active: boolean; used: number; models: number };
type Msg = { ok: boolean; message: string } | null;
const cell = "w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-sm hover:border-stone-300 focus:border-stone-400 focus:bg-white";

function PartRow({ p }: { p: Part }) {
  const [v, setV] = useState({ name: p.name, code: p.code, estCost: p.estCost === null ? "" : String(p.estCost) });
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const save = (k: "name" | "code" | "estCost") => {
    const before = k === "estCost" ? (p.estCost === null ? "" : String(p.estCost)) : p[k];
    if (v[k] === before) return;
    start(async () => {
      const r = await updatePartAction(p.id, { [k]: v[k] });
      setM(r.ok ? null : r);
      if (!r.ok) setV((x) => ({ ...x, [k]: before }));
    });
  };
  const input = (k: "name" | "code" | "estCost", extra: string, label: string) => (
    <input
      value={v[k]}
      aria-label={label}
      disabled={pending}
      onChange={(e) => setV({ ...v, [k]: e.target.value })}
      onBlur={() => save(k)}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      className={`${cell} ${extra}`}
    />
  );
  return (
    <tr className={`border-b border-stone-100 last:border-0 ${p.active ? "" : "text-stone-400"}`}>
      <td className="py-0.5 pr-2">
        {input("name", "", "名前")}
        {m && <span role="alert" className="block px-1.5 text-xs text-[#8a1c12]">{m.message}</span>}
      </td>
      <td className="w-36 py-0.5 pr-2">{input("code", "font-mono text-xs", "コード")}</td>
      <td className={`w-32 py-0.5 pr-2 ${v.estCost === "" ? "[&_input]:border-[#c0392b] [&_input]:bg-[#fbe1de]" : ""}`}>{input("estCost", "text-right font-mono", "見込みの仕入単価（円）")}</td>
      <td className="w-16 py-0.5 pr-2 text-center">
        <input
          type="checkbox"
          aria-label="使う"
          checked={p.active}
          disabled={pending}
          onChange={(e) => start(async () => setM(await updatePartAction(p.id, { active: e.target.checked })))}
        />
      </td>
      <td className="w-28 py-0.5 text-xs">
        <Link href={`/listing/parts/${p.id}`} className={p.models === 0 ? "text-[#7a2e05] underline" : "text-blue-800 hover:underline"}>
          {p.models === 0 ? "型番なし" : `型番 ${p.models}`}
        </Link>
        {p.used > 0 && <span className="block text-stone-500">使用 {p.used}</span>}
      </td>
    </tr>
  );
}

export function PartsCategory({ k }: { k: { key: string; name: string; parts: Part[] } }) {
  const [name, setName] = useState("");
  const [cost, setCost] = useState("");
  const [m, setM] = useState<Msg>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-sm font-bold">
        {k.name} <span className="font-normal text-stone-500">（{k.parts.length}）</span>
      </h3>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-stone-500">
          <tr className="border-b border-stone-200">
            <th className="px-1.5 py-1 font-medium">名前</th>
            <th className="px-1.5 py-1 font-medium">コード</th>
            <th className="px-1.5 py-1 text-right font-medium">見込み単価（円）</th>
            <th className="py-1 text-center font-medium">使う</th>
            <th className="py-1 font-medium">機種の型番</th>
          </tr>
        </thead>
        <tbody>
          {k.parts.map((p) => (
            <PartRow key={p.id} p={p} />
          ))}
        </tbody>
      </table>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await addPartAction(k.key, name, cost);
            setM(r);
            if (r.ok) {
              setName("");
              setCost("");
            }
          });
        }}
        className="flex flex-wrap items-center gap-2 pt-1"
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`${k.name}を足す（名前）`} className="min-w-0 flex-1 rounded-md border border-[#cfcfc8] bg-white px-2 py-1 text-sm" />
        <input value={cost} onChange={(e) => setCost(e.target.value)} placeholder="単価（円）" inputMode="numeric" className="w-28 rounded-md border border-[#cfcfc8] bg-white px-2 py-1 text-right font-mono text-sm" />
        <button type="submit" disabled={pending || !name} className="inline-flex min-h-8 items-center rounded-md border border-[#cfcfc8] bg-white px-2.5 text-xs font-medium disabled:opacity-50">
          足す
        </button>
        {m && <span role={m.ok ? "status" : "alert"} className={`text-xs ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>{m.message}</span>}
      </form>
    </div>
  );
}
