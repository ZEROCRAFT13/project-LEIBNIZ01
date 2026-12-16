"use client";

import { startTransition, useActionState, useState } from "react";
import { startPacingAction, stopPacingAction } from "./actions";

const input = "rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-right font-mono text-sm";

/** 時間帯の自動運用を始める（代表の承認）。入力が初期値に戻らないよう、自分で集めて送る */
export function PacingStartForm({ campaigns, capSet }: { campaigns: { campaignId: string; name: string; dailyBudget: number | null }[]; capSet: boolean }) {
  const [state, act, pending] = useActionState(startPacingAction, null);
  const [picked, setPicked] = useState<string[]>([]);
  const [v, setV] = useState({ peakStart: "17", peakEnd: "23", minPct: "50", maxPct: "150" });
  const num = (k: keyof typeof v, label: string, unit: string, min: number, max: number) => (
    <label className="flex items-center gap-1.5 text-sm">
      {label}
      <input type="number" min={min} max={max} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} className={`${input} w-20`} />
      {unit}
    </label>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!window.confirm(`選んだ ${picked.length} キャンペーンの入札を、毎時自動で変えます（夜 ${v.peakStart}〜${v.peakEnd}時は厚く、ほかは絞る。基本の入札の ${v.minPct}〜${v.maxPct}%）。予算の額は変えません。始めますか？`)) return;
        const fd = new FormData();
        for (const [k, x] of Object.entries(v)) fd.set(k, x);
        for (const id of picked) fd.append("campaignId", id);
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-3"
    >
      <fieldset className="flex flex-col gap-1 text-sm">
        <legend className="mb-1 font-bold">対象のキャンペーン（SP・配信中）</legend>
        {campaigns.length === 0 ? (
          <p className="text-stone-600">SP の配信中のキャンペーンがありません。</p>
        ) : (
          <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-md border border-[#cfcfc8] bg-white px-3 py-2">
            {campaigns.map((c) => (
              <li key={c.campaignId}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.includes(c.campaignId)}
                    onChange={(e) => setPicked((cur) => (e.target.checked ? [...cur, c.campaignId] : cur.filter((x) => x !== c.campaignId)))}
                  />
                  <span>{c.name}</span>
                  <span className="font-mono text-xs text-stone-500">{c.dailyBudget !== null ? `1日 ${c.dailyBudget.toLocaleString("ja-JP")}円` : ""}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <span className="flex items-center gap-1.5 text-sm">
          夜（厚くする時間）
          <input type="number" min={7} max={23} value={v.peakStart} onChange={(e) => setV({ ...v, peakStart: e.target.value })} className={`${input} w-16`} />〜
          <input type="number" min={8} max={24} value={v.peakEnd} onChange={(e) => setV({ ...v, peakEnd: e.target.value })} className={`${input} w-16`} />時
        </span>
        {num("minPct", "下げてよい幅：基本の入札の", "%まで", 10, 100)}
        {num("maxPct", "上げてよい幅：", "%まで", 100, 300)}
      </div>
      <p className="text-xs leading-5 text-stone-600">
        深夜（23〜7時）はいちばん絞り、朝〜昼は控えめ、夜は厚くします。止めることはしません。毎時、今日の予算の使い具合を読み、使いすぎなら下げ、余っていれば上げます。予算の額は変えず、広告の1日の上限は超えません。1クリックの上限（直近30日の実績と目標の ACOS から計算）があれば、それも超えません。変えたことはすべて下に残ります。
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending || picked.length === 0 || !capSet}
          className="inline-flex min-h-10 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60"
        >
          {pending ? "始めています…" : "この内容で自動運用を始める（承認）"}
        </button>
        {!capSet && <span className="text-sm text-[#7a2e05]">先に、上の「広告の1日の上限」を決めてください。</span>}
      </div>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {state.message}
        </p>
      )}
    </form>
  );
}

export function PacingStopButton() {
  const [state, act, pending] = useActionState(stopPacingAction, null);
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (window.confirm("自動運用を止め、自動で変えた入札を基本の入札に戻します。よろしいですか？")) startTransition(() => act());
        }}
        className="inline-flex min-h-9 items-center self-start rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 disabled:opacity-60"
      >
        {pending ? "止めています…" : "自動運用を止める（入札を基本に戻す）"}
      </button>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {state.message}
        </p>
      )}
    </div>
  );
}
