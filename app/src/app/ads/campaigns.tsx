"use client";

import { startTransition, useActionState, useState } from "react";
import { campaignAction, readUsageAction } from "./actions";

// キャンペーンを直す（名前・1日の予算・停止・再開・削除）。押したときに広告 API で変わる

const input = "rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm";
const btn = "inline-flex min-h-8 items-center rounded-md border px-3 text-sm font-medium disabled:opacity-60";

export function CampaignEditor({ c }: { c: { campaignId: string; name: string; state: string; dailyBudget: number | null } }) {
  const [s, act, pending] = useActionState(campaignAction, null);
  const [name, setName] = useState(c.name);
  const [budget, setBudget] = useState(c.dailyBudget === null ? "" : String(c.dailyBudget));
  const send = (kind: string, extra: Record<string, string> = {}, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    const fd = new FormData();
    fd.set("campaignId", c.campaignId);
    fd.set("kind", kind);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    startTransition(() => act(fd));
  };
  return (
    <details className="text-sm">
      <summary className="cursor-pointer whitespace-nowrap text-blue-800">変える</summary>
      <div className="mt-2 flex w-[24rem] max-w-full flex-col gap-2 rounded-md border border-stone-300 bg-stone-50 px-3 py-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send("rename", { name }, `名前を「${name.trim()}」に変えます。よろしいですか？`);
          }}
          className="flex items-center gap-2"
        >
          <input aria-label="キャンペーン名" value={name} maxLength={128} onChange={(e) => setName(e.target.value)} className={`${input} min-w-0 flex-1`} />
          <button type="submit" disabled={pending || name.trim() === c.name} className={`${btn} border-stone-400 bg-white`}>
            名前を変える
          </button>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send("budget", { value: budget }, `1日の予算を ${Number(budget).toLocaleString("ja-JP")}円に変えます。よろしいですか？`);
          }}
          className="flex items-center gap-2"
        >
          <input aria-label="1日の予算（円）" type="number" min={100} step={100} value={budget} onChange={(e) => setBudget(e.target.value)} className={`${input} w-32 text-right font-mono`} />
          <span>円</span>
          <button type="submit" disabled={pending || budget === String(c.dailyBudget ?? "")} className={`${btn} border-stone-400 bg-white`}>
            1日の予算を変える
          </button>
        </form>
        <div className="flex flex-wrap gap-2">
          {c.state === "ENABLED" && (
            <button type="button" disabled={pending} onClick={() => send("pause", {}, `「${c.name}」を一時停止します。よろしいですか？`)} className={`${btn} border-stone-400 bg-white`}>
              一時停止
            </button>
          )}
          {c.state === "PAUSED" && (
            <button type="button" disabled={pending} onClick={() => send("resume", {}, `「${c.name}」を再開します。よろしいですか？`)} className={`${btn} border-blue-800 bg-blue-800 text-white`}>
              再開
            </button>
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => send("archive", {}, `「${c.name}」を削除します。Amazon ではアーカイブになり、元に戻せません。よろしいですか？`)}
            className={`${btn} border-[#8a1c12] bg-white text-[#8a1c12]`}
          >
            削除（元に戻せません）
          </button>
        </div>
        {pending && <p className="text-xs text-stone-600">Amazon に送っています…</p>}
        {s && (
          <p role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
            {s.message}
          </p>
        )}
      </div>
    </details>
  );
}

/** 今の予算の使い具合を読む（読むだけ） */
export function ReadUsageButton() {
  const [s, act, pending] = useActionState(readUsageAction, null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => startTransition(() => act())}
        className={`${btn} border-stone-400 bg-white`}
      >
        {pending ? "読んでいます…" : "今の使い具合を読む"}
      </button>
      {s && (
        <span role={s.ok ? "status" : "alert"} className={`text-xs ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {s.message}
        </span>
      )}
    </div>
  );
}
