"use client";

import { useState } from "react";
import { EXTRA_GROUPS_MAX } from "@/lib/amazon-ads/create-calc";

type Listing = { id: number; skuCode: string; sellerSku: string };
const input = "rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm";

/** マニュアルの下書きに広告グループを足す（追加設計書 6章）。上のキーワードは主力の広告グループ（選んだ出品すべて）に入る */
export function ExtraGroupsFields({ listings, chosen }: { listings: Listing[]; chosen: string[] }) {
  const [count, setCount] = useState(0);
  const options = listings.filter((l) => chosen.includes(String(l.id)));
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-4 py-3">
      <input type="hidden" name="extraCount" value={count} />
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm font-bold">広告グループを足す（任意）</span>
        <button
          type="button"
          disabled={count >= EXTRA_GROUPS_MAX}
          onClick={() => setCount((c) => Math.min(EXTRA_GROUPS_MAX, c + 1))}
          className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium disabled:opacity-60"
        >
          ＋ 広告グループ
        </button>
        <span className="text-xs leading-5 text-stone-600">
          上のキーワードは主力の広告グループ（選んだ出品すべて）に入ります。スペック指名（GPU ごとなど）は、ここで出品とキーワードを分けて足せます。{EXTRA_GROUPS_MAX}つまで。
        </span>
      </div>
      {Array.from({ length: count }, (_, i) => (
        <fieldset key={i} className="flex flex-col gap-2 rounded-md border border-stone-200 px-3 py-2">
          <legend className="px-1 text-xs font-bold">足す広告グループ {i + 1}</legend>
          <label className="flex flex-col gap-1 text-sm">
            名前
            <input name={`extraName_${i}`} maxLength={128} placeholder="例：RTX 5070 指名" className={input} />
          </label>
          <div className="flex max-h-48 flex-wrap gap-3 overflow-y-auto text-sm">
            {options.map((l) => (
              <label key={l.id} className="flex items-center gap-1.5">
                <input type="checkbox" name={`extraListing_${i}`} value={l.id} />
                <span className="font-mono text-xs">{l.skuCode}</span>
              </label>
            ))}
            {options.length === 0 && <span className="text-xs text-stone-600">先に上で出品を選んでください。</span>}
          </div>
          <label className="flex flex-col gap-1 text-sm">
            キーワード（1行に1つ。書き方は上と同じ）
            <textarea name={`extraKeywords_${i}`} rows={4} className={`${input} font-mono`} />
          </label>
        </fieldset>
      ))}
      {count > 0 && (
        <button type="button" onClick={() => setCount((c) => Math.max(0, c - 1))} className="self-start text-xs text-stone-600 underline">
          最後の広告グループをやめる
        </button>
      )}
    </section>
  );
}
