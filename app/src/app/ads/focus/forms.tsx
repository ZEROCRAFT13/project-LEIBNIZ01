"use client";

import { startTransition, useActionState, useState } from "react";
import { ListingPicker } from "../new/listing-picker";
import { addRivalAction, focusDraftAction, removeRivalAction, type FocusState } from "./actions";
import { STANCE_LABEL, type Purpose, type Rival } from "@/lib/amazon-ads/focus-calc";
import type { PickListing } from "@/lib/amazon-ads/listing-picks-calc";

const input = "rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm";
const primary = "inline-flex min-h-10 items-center self-start rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60";

function Message({ state }: { state: FocusState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {state.message}
    </p>
  );
}

/** 自社商品・想定敵の広告の下書きをまとめて作る */
export function FocusForm({ purpose, listings, initialPicks, keywords, bid }: { purpose: Purpose; listings: PickListing[]; initialPicks: string[]; keywords?: string; bid: number }) {
  const [state, action, pending] = useActionState(focusDraftAction, null);
  const [picks, setPicks] = useState(initialPicks);
  return (
    <form
      // action={…} だと、エラーのときに入力が初めの値に戻るので、自分で送る（「新しい広告」と同じ）
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.delete("listingId");
        for (const id of picks) fd.append("listingId", id);
        startTransition(() => action(fd));
      }}
      className="flex max-w-2xl flex-col gap-4"
    >
      <input type="hidden" name="purpose" value={purpose} />
      <ListingPicker listings={listings} picks={picks} onChange={setPicks} />
      {keywords !== undefined && (
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-bold">狙う自社の名前（1行に1つ）</span>
          <textarea name="keywords" rows={5} defaultValue={keywords} className={`${input} font-mono text-xs leading-5`} />
          <span className="text-xs leading-5 text-stone-600">「キーワード, 一致の種類, 入札（なくてよい）」。空にすると、商品ページを狙う下書きだけを作ります。</span>
        </label>
      )}
      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-bold">合わせた1日の予算（円）</span>
          <input name="totalBudget" type="number" min={100} step={100} defaultValue={400} required className={`${input} w-36 text-right font-mono`} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-bold">入札（円）</span>
          <input name="bid" type="number" min={2} defaultValue={bid} required className={`${input} w-28 text-right font-mono`} />
        </label>
      </div>
      <button type="submit" disabled={pending || picks.length === 0} className={primary}>
        {pending ? "作っています…" : purpose === "own" ? "自社商品への広告の下書きを作る" : "想定敵への広告の下書きを作る"}
      </button>
      <Message state={state} />
    </form>
  );
}

export function AddRivalForm({ series }: { series: { key: string; name: string }[] }) {
  const [state, action, pending] = useActionState(addRivalAction, null);
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-bold">当てるか</span>
          <select name="stance" className={input}>
            <option value="target">{STANCE_LABEL.target}</option>
            <option value="avoid">{STANCE_LABEL.avoid}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-bold">ASIN・商品ページの URL・ブランド名</span>
          <input name="value" required className={`${input} w-72`} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-bold">メモ</span>
          <input name="label" maxLength={100} className={`${input} w-48`} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-bold">対象のシリーズ</span>
          <select name="scope" className={input}>
            <option value="all">すべて</option>
            {series.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={pending} className={primary}>
          登録する
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function RivalRow({ r, scopeName }: { r: Rival; scopeName: string }) {
  const [state, action, pending] = useActionState(removeRivalAction, null);
  return (
    <li className="flex flex-wrap items-center gap-2 border-b border-stone-200 py-1.5 text-sm last:border-b-0">
      {r.kind === "asin" ? (
        <a href={`https://www.amazon.co.jp/dp/${r.value}`} target="_blank" rel="noreferrer" className="font-mono text-blue-800 hover:underline">
          {r.value}
        </a>
      ) : (
        <span className="font-medium">{r.value}</span>
      )}
      <span className="text-xs text-stone-600">
        {r.kind === "asin" ? "商品" : "ブランド"}・{scopeName}
      </span>
      {r.label && <span>{r.label}</span>}
      <form action={action}>
        <input type="hidden" name="id" value={r.id} />
        <button type="submit" disabled={pending} aria-label={`${r.value} を外す`} className="rounded-md border border-[#cfcfc8] bg-white px-2 py-0.5 text-xs disabled:opacity-60">
          外す
        </button>
      </form>
      <Message state={state} />
    </li>
  );
}
