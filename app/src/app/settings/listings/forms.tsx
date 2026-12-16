"use client";

import { startTransition, useActionState, useState } from "react";
import { createSkusAction, importNowAction, registerAction, registerSuggestedAction, type ListingsState } from "./actions";

const btn = "inline-flex min-h-9 items-center rounded-md border px-3.5 text-sm font-medium disabled:opacity-60";

function Msg({ s }: { s: ListingsState }) {
  if (!s) return null;
  return (
    <p role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {s.message}
    </p>
  );
}

export function ImportNowButton() {
  const [s, act, pending] = useActionState(importNowAction, null);
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" disabled={pending} onClick={() => startTransition(() => act())} className={`${btn} border-[#cfcfc8] bg-white text-stone-900`}>
        {pending ? "Amazon から読んでいます…（1分ほど）" : "今すぐ読み込む"}
      </button>
      <Msg s={s} />
    </div>
  );
}

export function RegisterSuggestedButton({ count }: { count: number }) {
  const [s, act, pending] = useActionState(registerSuggestedAction, null);
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={pending || count === 0}
        onClick={() => {
          if (window.confirm(`提案どおりに ${count} 件を機種にひもづけます。ひもづけると、在庫や自社出荷の出品数の ToDo にもつながります。よろしいですか？`)) startTransition(() => act());
        }}
        className={`${btn} border-blue-800 bg-blue-800 text-white`}
      >
        {pending ? "ひもづけています…" : `提案どおりにまとめてひもづける（${count}件）`}
      </button>
      <Msg s={s} />
    </div>
  );
}

/** 1件ずつ機種を選んでひもづける */
export function RegisterRow({ sellerSku, skus, suggested }: { sellerSku: string; skus: { id: number; code: string; name: string }[]; suggested: number | null }) {
  const [skuId, setSkuId] = useState(suggested ? String(suggested) : "");
  const [s, act, pending] = useActionState(registerAction, null);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <select value={skuId} onChange={(e) => setSkuId(e.target.value)} aria-label={`${sellerSku} をひもづける機種`} className="max-w-56 rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm">
          <option value="">機種を選ぶ</option>
          {skus.map((k) => (
            <option key={k.id} value={k.id}>
              {k.code} {k.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={pending || !skuId}
          onClick={() => {
            const fd = new FormData();
            fd.set("sellerSku", sellerSku);
            fd.set("skuId", skuId);
            startTransition(() => act(fd));
          }}
          className={`${btn} min-h-8 border-[#cfcfc8] bg-white text-stone-900`}
        >
          {pending ? "…" : "ひもづける"}
        </button>
      </div>
      <Msg s={s} />
    </div>
  );
}

/** 機種の案：まとめて作る（key なし）か、1件だけ作る（key あり） */
export function CreateSkusButton({ count, proposalKey, code }: { count?: number; proposalKey?: string; code?: string }) {
  const [s, act, pending] = useActionState(createSkusAction, null);
  const one = proposalKey !== undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={pending || (!one && !count)}
        onClick={() => {
          const msg = one
            ? `${code} を作り、出品をひもづけます。よろしいですか？`
            : `案どおりに ${count} 件の機種を作り、出品をひもづけます。ひもづけると、在庫や自社出荷の出品数の ToDo にもつながります。よろしいですか？`;
          if (!window.confirm(msg)) return;
          const fd = new FormData();
          if (one) fd.set("key", proposalKey);
          startTransition(() => act(fd));
        }}
        className={one ? `${btn} min-h-8 border-[#cfcfc8] bg-white text-stone-900` : `${btn} border-blue-800 bg-blue-800 text-white`}
      >
        {pending ? "作っています…" : one ? "この案で作る" : `案どおりにまとめて作る（${count}件）`}
      </button>
      <Msg s={s} />
    </div>
  );
}
