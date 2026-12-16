"use client";

import { startTransition, useActionState, useState } from "react";
import type { PricingSettings } from "@/lib/listing/pricing-calc";
import { ackPriceAction, fillSuggestedAction, saveSettingsAction, setPartCostAction, setPriceAction, type SimpleState } from "./actions";

// 売価まわりの入力（値が消えないよう、どれも onSubmit / startTransition で送る）

function Msg({ s, small }: { s: SimpleState; small?: boolean }) {
  if (!s || (s.ok && small)) return null;
  return (
    <span role={s.ok ? "status" : "alert"} className={`${small ? "text-xs" : "text-sm"} ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {s.message}
    </span>
  );
}

const fmt = (n: number | null) => (n === null ? "" : n.toLocaleString("ja-JP"));

/** 売価の欄（Enter か欄を離れたら保存）。提案の売価があれば「提案」で入れる */
export function PriceCell({ childId, price, suggested }: { childId: number; price: number | null; suggested: number | null }) {
  const [s, act, pending] = useActionState(setPriceAction, null);
  const [text, setText] = useState(fmt(price));
  const send = (v: string) => {
    const fd = new FormData();
    fd.set("childId", String(childId));
    fd.set("price", v);
    startTransition(() => act(fd));
  };
  const save = () => {
    const now = text.normalize("NFKC").replace(/[,\s円¥]/g, "");
    if (now === (price === null ? "" : String(price))) return;
    send(now);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="flex flex-col items-end gap-0.5"
    >
      <div className="flex items-center gap-1">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          inputMode="numeric"
          aria-label="売価（税込）"
          disabled={pending}
          className={`w-28 rounded-md border px-2 py-1 text-right font-mono text-sm ${price === null ? "border-[#c0392b] bg-[#fbe1de]" : "border-[#cfcfc8] bg-white"}`}
        />
        {suggested !== null && suggested !== price && (
          <button
            type="button"
            title={`提案の売価 ${fmt(suggested)}円にする`}
            onClick={() => {
              setText(fmt(suggested));
              send(String(suggested));
            }}
            className="rounded border border-[#cfcfc8] bg-white px-1.5 py-0.5 text-xs text-blue-800"
          >
            提案
          </button>
        )}
      </div>
      <Msg s={s} small />
    </form>
  );
}

export function AckButton({ childId, kind }: { childId: number; kind: "loss" | "jump" }) {
  const [s, act, pending] = useActionState(ackPriceAction, null);
  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          const fd = new FormData();
          fd.set("childId", String(childId));
          fd.set("kind", kind);
          startTransition(() => act(fd));
        }}
        className="ml-2 rounded border border-[#cfcfc8] bg-white px-1.5 py-0.5 text-xs"
      >
        {kind === "loss" ? "この売価で確認した" : "この値動きで確認した"}
      </button>
      <Msg s={s} small />
    </>
  );
}

export function FillSuggestedButton({ seriesId, count }: { seriesId: number; count: number }) {
  const [s, act, pending] = useActionState(fillSuggestedAction, null);
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending || count === 0}
        onClick={() => {
          const fd = new FormData();
          fd.set("seriesId", String(seriesId));
          startTransition(() => act(fd));
        }}
        className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3 text-sm disabled:opacity-60"
      >
        {pending ? "入れています…" : `売価が空の ${count} 件に提案の売価を入れる`}
      </button>
      <Msg s={s} />
    </div>
  );
}

export function PartCostForm({ partId, cost }: { partId: number; cost: number | null }) {
  const [s, act, pending] = useActionState(setPartCostAction, null);
  const [text, setText] = useState(fmt(cost));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("partId", String(partId));
        fd.set("cost", text);
        startTransition(() => act(fd));
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <label className="text-sm text-stone-700" htmlFor="est-cost">
        見込みの仕入単価
      </label>
      <input id="est-cost" value={text} onChange={(e) => setText(e.target.value)} inputMode="numeric" className="w-32 rounded-md border border-[#cfcfc8] px-2 py-1 text-right font-mono text-sm" />
      <span className="text-sm">円</span>
      <button type="submit" disabled={pending} className="rounded-md border border-blue-800 bg-blue-800 px-3 py-1 text-sm text-white disabled:opacity-60">
        保存
      </button>
      <Msg s={s} />
    </form>
  );
}

const ROUNDING: [string, string][] = [
  ["1:0", "1円単位（切り上げ）"],
  ["10:0", "10円単位"],
  ["100:0", "100円単位"],
  ["1000:800", "末尾 800（例 219,800）"],
  ["1000:980", "末尾 980（例 219,980）"],
  ["1000:0", "1,000円単位"],
];

export function SettingsForm({ initial }: { initial: PricingSettings }) {
  const [s, act, pending] = useActionState(saveSettingsAction, null);
  const [v, setV] = useState(initial);
  const [lines, setLines] = useState(initial.costLines.map((l) => ({ ...l, value: String(l.value) })));
  const up = <K extends keyof PricingSettings>(k: K, val: PricingSettings[K]) => setV((cur) => ({ ...cur, [k]: val }));
  const rkey = `${v.roundUnit}:${v.roundEnding}`;
  const field = "flex flex-col gap-1 text-sm";
  const input = "rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("settings", JSON.stringify({ ...v, costLines: lines.map((l) => ({ ...l, value: Number(String(l.value).replace(/,/g, "")) })) }));
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-5"
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <label className={field}>
          <span className="text-stone-600">消費税の扱い</span>
          <select value={v.taxMode} onChange={(e) => up("taxMode", e.target.value === "in" ? "in" : "ex")} className={input}>
            <option value="ex">課税事業者（税抜で数える）</option>
            <option value="in">免税事業者（税込のまま）</option>
          </select>
        </label>
        <label className={field}>
          <span className="text-stone-600">仕入単価・円のコストの入力</span>
          <select value={v.costIn} onChange={(e) => up("costIn", e.target.value === "in" ? "in" : "ex")} className={input}>
            <option value="ex">税抜で入れる</option>
            <option value="in">税込で入れる</option>
          </select>
        </label>
        <label className={field}>
          <span className="text-stone-600">消費税率 %</span>
          <input type="number" step="0.01" value={v.taxRate} onChange={(e) => up("taxRate", Number(e.target.value))} className={input} />
        </label>
        <label className={field}>
          <span className="text-stone-600">Amazon 販売手数料 %（税込売価に対して）</span>
          <input type="number" step="0.01" value={v.feeRate} onChange={(e) => up("feeRate", Number(e.target.value))} className={input} />
        </label>
        <label className={field}>
          <span className="text-stone-600">目標の利益率 %</span>
          <input type="number" step="0.1" value={v.targetMargin} onChange={(e) => up("targetMargin", Number(e.target.value))} className={input} />
        </label>
        <label className={field}>
          <span className="text-stone-600">利益率の下限 %</span>
          <input type="number" step="0.1" value={v.minMargin} onChange={(e) => up("minMargin", Number(e.target.value))} className={input} />
        </label>
        <label className={field}>
          <span className="text-stone-600">端数のそろえ方</span>
          <select
            value={ROUNDING.some(([k]) => k === rkey) ? rkey : "1:0"}
            onChange={(e) => {
              const [u, end] = e.target.value.split(":").map(Number);
              setV((cur) => ({ ...cur, roundUnit: u, roundEnding: end }));
            }}
            className={input}
          >
            {ROUNDING.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className={field}>
          <span className="text-stone-600">値動きで止める幅 %</span>
          <input type="number" step="1" value={v.jumpPct} onChange={(e) => up("jumpPct", Number(e.target.value))} className={input} />
        </label>
        {v.taxMode === "in" && (
          <label className="flex items-center gap-2 self-end text-sm">
            <input type="checkbox" checked={v.feeTax} onChange={(e) => up("feeTax", e.target.checked)} />
            手数料に消費税を足して計算する
          </label>
        )}
      </div>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-bold">1台あたりの共通コスト</h3>
        <table className="w-full max-w-2xl text-sm">
          <thead className="text-left text-stone-600">
            <tr>
              <th className="py-1 font-medium">名目</th>
              <th className="py-1 font-medium">種類</th>
              <th className="whitespace-nowrap py-1 text-right font-medium">値</th>
              <th className="whitespace-nowrap py-1 font-medium">消費税なし</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="py-1 pr-2">
                  <input value={l.name} onChange={(e) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className={`${input} w-full`} aria-label="名目" />
                </td>
                <td className="py-1 pr-2">
                  <select value={l.type} onChange={(e) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, type: e.target.value === "pct" ? "pct" : "fixed" } : x)))} className={input} aria-label="種類">
                    <option value="fixed">1台あたり（円）</option>
                    <option value="pct">売価の %</option>
                  </select>
                </td>
                <td className="py-1 pr-2">
                  <input value={l.value} onChange={(e) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} className={`${input} w-28 text-right font-mono`} aria-label="値" />
                </td>
                <td className="py-1 pr-2 text-center">
                  <input type="checkbox" checked={l.notax} onChange={(e) => setLines((cur) => cur.map((x, j) => (j === i ? { ...x, notax: e.target.checked } : x)))} aria-label="消費税なし" />
                </td>
                <td className="py-1">
                  <button type="button" onClick={() => setLines((cur) => cur.filter((_, j) => j !== i))} className="whitespace-nowrap text-xs text-[#8a1c12]">
                    消す
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" onClick={() => setLines((cur) => [...cur, { name: "", type: "fixed", value: "0", notax: false }])} className="self-start rounded-md border border-[#cfcfc8] bg-white px-3 py-1 text-sm">
          ＋ コストを足す
        </button>
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
          {pending ? "保存しています…" : "保存する"}
        </button>
        <Msg s={s} />
      </div>
    </form>
  );
}
