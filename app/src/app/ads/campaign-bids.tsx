"use client";

import { startTransition, useActionState, useState } from "react";
import type { CampaignBids } from "@/lib/amazon-ads/bids";
import { bidRange, checkBid, scaleBid } from "@/lib/amazon-ads/bids-calc";
import { bidAction } from "./actions";

const input = "rounded-md border border-[#cfcfc8] bg-white px-2 py-1 text-right font-mono text-sm";
const btn = "inline-flex min-h-8 items-center rounded-md border px-3 text-sm font-medium disabled:opacity-60";
const plain = `${btn} border-stone-400 bg-white`;

/** キャンペーンの入札。押すと一覧が開き、1つずつ・まとめて直して「入札を変える」で Amazon に送る */
export function CampaignBidsCell({ campaignId, name, bids, paced, dailyBudget }: { campaignId: string; name: string; bids: CampaignBids; paced: boolean; dailyBudget: number | null }) {
  const [s, act, pending] = useActionState(bidAction, null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [all, setAll] = useState("");
  const { targets } = bids;
  if (targets.length === 0)
    return bids.initial === null ? (
      <>—</>
    ) : (
      <>
        {bidRange([bids.initial])}
        <span className="block text-xs whitespace-normal text-stone-500">作ったときの額。次の読み込み（最大6時間）のあとに変えられます</span>
      </>
    );
  const valueOf = (t: (typeof targets)[number]) => edits[t.targetId] ?? String(t.bid);
  const changes = targets.filter((t) => valueOf(t) !== String(t.bid)).map((t) => ({ targetId: t.targetId, from: t.bid, to: valueOf(t).trim() === "" ? NaN : Number(valueOf(t)) }));
  const bad = changes.map((x) => checkBid(x.to, { dailyBudget, maxBid: null })).find((x) => x !== null) ?? null;
  const setEach = (f: (bid: number) => string) => setEdits(Object.fromEntries(targets.map((t) => [t.targetId, f(t.bid)])));
  const send = () => {
    const text = `「${name}」の入札を${changes.length}件変えます（${bidRange(changes.map((x) => x.from))} → ${bidRange(changes.map((x) => x.to))}）。すぐ Amazon に反映します。よろしいですか？`;
    if (!window.confirm(text)) return;
    const fd = new FormData();
    fd.set("campaignId", campaignId);
    fd.set("changes", JSON.stringify(changes));
    startTransition(() => act(fd));
  };
  return (
    <details>
      <summary className="cursor-pointer text-blue-800">
        {bidRange(targets.map((t) => t.bid))}
        {paced && <span className="block text-xs text-stone-500">基本。いま {bidRange(targets.map((t) => t.sent))}</span>}
      </summary>
      <div className="mt-2 flex w-[22rem] max-w-full flex-col gap-2 rounded-md border border-stone-300 bg-stone-50 px-3 py-2 text-left font-sans whitespace-normal">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1">
            全部を
            <input type="number" min={2} value={all} onChange={(e) => setAll(e.target.value)} aria-label="全部をそろえる入札（円）" className={`${input} w-20`} />円に
          </label>
          <button type="button" disabled={all === ""} onClick={() => setEach(() => all)} className={plain}>
            そろえる
          </button>
          <button type="button" onClick={() => setEach((b) => String(scaleBid(b, 90)))} className={plain}>
            10%下げる
          </button>
          <button type="button" onClick={() => setEach((b) => String(scaleBid(b, 110)))} className={plain}>
            10%上げる
          </button>
        </div>
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto text-sm">
          {targets.map((t) => (
            <li key={t.targetId} className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">
                {t.label}
                {t.groupName && <span className="block text-xs text-stone-500">{t.groupName}</span>}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <input
                  type="number"
                  min={2}
                  value={valueOf(t)}
                  onChange={(e) => setEdits((cur) => ({ ...cur, [t.targetId]: e.target.value }))}
                  aria-label={`${t.label}の入札（円）`}
                  className={`${input} w-20 ${valueOf(t) !== String(t.bid) ? "border-blue-700 bg-blue-50" : ""}`}
                />
                円
              </span>
            </li>
          ))}
        </ul>
        {paced && <p className="text-xs leading-5 text-stone-600">時間帯の自動運用の対象です。変えるのは基本の入札で、実際の入札は時間帯の割合を掛けた額になります。</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={pending || changes.length === 0 || bad !== null} onClick={send} className={`${btn} border-blue-800 bg-blue-800 text-white`}>
            {pending ? "Amazon に送っています…" : `入札を変える（${changes.length}件）`}
          </button>
          <button type="button" disabled={pending || changes.length === 0} onClick={() => setEdits({})} className={plain}>
            元に戻す
          </button>
        </div>
        {bad && (
          <p role="alert" className="text-sm text-[#8a1c12]">
            {bad}
          </p>
        )}
        {s && (
          <p role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
            {s.message}
          </p>
        )}
      </div>
    </details>
  );
}
