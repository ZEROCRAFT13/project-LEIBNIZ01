"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { MarginOption } from "@/lib/listing/pricing-calc";
import { marginPricesAction, restorePricesAction } from "./actions";

// 利益率から売価を決めるプルダウン（前の出品台帳と同じ：5〜30% の5%刻み。1つずつ・まとめて。まとめては元に戻せる）

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

const menuCls = "absolute right-0 top-full z-30 mt-1 w-80 rounded-lg border border-stone-300 bg-white p-1.5 text-left shadow-lg";
const itemCls =
  "grid w-full grid-cols-[3.5rem_1fr_auto_1rem] items-baseline gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-[#e7edfc] focus-visible:bg-[#e7edfc] disabled:opacity-50 disabled:hover:bg-transparent";

/** 1つの構成：利益・利益率の欄を押すと、利益率ごとの売価が出る */
export function MarginMenu({
  seriesId,
  childId,
  price,
  profit,
  margin,
  targetPct,
  options,
  disabled,
}: {
  seriesId: number;
  childId: number;
  price: number | null;
  profit: number | null;
  margin: number | null;
  targetPct: number;
  options: MarginOption[];
  disabled?: boolean;
}) {
  const { open, setOpen, ref } = usePopover();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const label = (
    <>
      <span className={profit !== null && profit < 0 ? "text-[#8a1c12]" : ""}>{yen(profit)}</span>
      {margin !== null && <span className="block text-stone-500">{(margin * 100).toFixed(1)}%</span>}
    </>
  );
  if (disabled) return <div className="text-right font-mono text-xs">{label}</div>;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={pending}
        onClick={() => setOpen((o) => !o)}
        title="利益率を選んで売価を変える"
        className="flex w-full items-baseline justify-end gap-1.5 rounded-md border border-transparent px-1.5 py-1 text-right font-mono text-xs hover:border-stone-300 hover:bg-white"
      >
        <span>{label}</span>
        <span aria-hidden className="text-[10px] text-stone-500">▾</span>
      </button>
      {open && (
        <div role="menu" className={menuCls}>
          <div className="border-b border-stone-200 px-2 pb-2 pt-1">
            <b className="text-sm">利益率を選んで売価を変える</b>
            <span className="block text-xs text-stone-600">今：{price === null ? "売価未設定" : `${yen(price)}（利益率 ${margin === null ? "—" : (margin * 100).toFixed(1) + "%"}）`}</span>
          </div>
          {options.map((o) => {
            const cur = o.price !== null && o.price === price;
            return (
              <button
                key={o.pct}
                type="button"
                role="menuitemradio"
                aria-checked={cur}
                disabled={o.price === null}
                className={itemCls}
                onClick={() => {
                  setOpen(false);
                  if (cur || o.price === null) return;
                  start(async () => {
                    const r = await marginPricesAction(seriesId, o.pct, [childId]);
                    setMsg(r?.ok ? null : (r?.message ?? null));
                  });
                }}
              >
                <span className="font-medium">
                  {o.pct}%{o.pct === targetPct && <span className="ml-1 rounded bg-[#e7edfc] px-1 text-[10px] text-[#1f4fd1]">目標</span>}
                </span>
                <span className="text-right font-mono">{o.price === null ? "計算できません" : yen(o.price)}</span>
                <span className="font-mono text-xs text-stone-500">{o.profit === null ? "" : `利益 ${yen(o.profit)}`}</span>
                <span className="text-[#1f4fd1]">{cur ? "✓" : ""}</span>
              </button>
            );
          })}
          <p className="border-t border-stone-200 px-2 pb-1 pt-2 text-xs leading-5 text-stone-600">売価は設定の端数ルールで切り上げるので、実際の利益率は選んだ率より少し高くなります。</p>
        </div>
      )}
      {msg && <span role="alert" className="block text-right text-xs text-[#8a1c12]">{msg}</span>}
    </div>
  );
}

/** まとめて：列の見出しのボタン。出品する構成すべて（組み合わせ不可・出品しないは対象外）。変えたあと「元に戻す」 */
export function MarginAllMenu({
  seriesId,
  targetPct,
  ranges,
  childIds = null,
  label = "利益・利益率",
  title = "出品する構成の売価をまとめて変える",
}: {
  seriesId: number;
  targetPct: number;
  ranges: { pct: number; lo: number | null; hi: number | null; count: number }[];
  /** 選んだ構成だけ（null ならシリーズの出品する構成すべて） */
  childIds?: number[] | null;
  label?: string;
  title?: string;
}) {
  const { open, setOpen, ref } = usePopover();
  const [pending, start] = useTransition();
  const [toast, setToast] = useState<{ ok: boolean; message: string; before?: { id: number; price: number | null }[] } | null>(null);
  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={pending}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 rounded-md border border-stone-300 bg-white px-2 py-1 text-xs font-medium"
      >
        {label} <span aria-hidden className="text-[10px] text-stone-500">▾</span>
      </button>
      {open && (
        <div role="menu" className={menuCls}>
          <div className="border-b border-stone-200 px-2 pb-2 pt-1">
            <b className="text-sm">{title}</b>
            <span className="block text-xs text-stone-600">利益率を選ぶと、それぞれの原価から売価を入れ直します（単価がそろっていない構成はそのまま）。</span>
          </div>
          {ranges.map((r) => (
            <button
              key={r.pct}
              type="button"
              role="menuitem"
              disabled={r.count === 0}
              className={itemCls}
              onClick={() => {
                setOpen(false);
                start(async () => setToast(await marginPricesAction(seriesId, r.pct, childIds)));
              }}
            >
              <span className="font-medium">
                {r.pct}%{r.pct === targetPct && <span className="ml-1 rounded bg-[#e7edfc] px-1 text-[10px] text-[#1f4fd1]">目標</span>}
              </span>
              <span className="text-right font-mono">{r.lo === null ? "—" : r.lo === r.hi ? yen(r.lo) : `${yen(r.lo)} 〜 ${yen(r.hi)}`}</span>
              <span className="text-xs text-stone-500">{r.count}件</span>
              <span />
            </button>
          ))}
          <p className="border-t border-stone-200 px-2 pb-1 pt-2 text-xs leading-5 text-stone-600">変えたあと、出てくる「元に戻す」で取り消せます。</p>
        </div>
      )}
      {toast && (
        <div role={toast.ok ? "status" : "alert"} className="fixed bottom-5 right-5 z-40 flex items-center gap-3 rounded-lg bg-stone-900 px-4 py-3 text-sm text-white shadow-lg">
          {toast.message}
          {toast.ok && toast.before && toast.before.length > 0 && (
            <button
              type="button"
              disabled={pending}
              onClick={() => start(async () => setToast(await restorePricesAction(seriesId, toast.before)))}
              className="rounded-md bg-white/15 px-2.5 py-1 font-medium hover:bg-white/25"
            >
              元に戻す
            </button>
          )}
          <button type="button" aria-label="閉じる" onClick={() => setToast(null)} className="text-white/70 hover:text-white">
            ×
          </button>
        </div>
      )}
    </div>
  );
}
