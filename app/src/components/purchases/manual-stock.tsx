"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { manualStockAction, type StockState } from "@/app/purchases/stock/actions";
import { beep } from "@/components/beep";

const input = "h-12 rounded-md border border-stone-400 bg-white px-3";
const field = "flex flex-col gap-1 text-sm font-medium";

function Message({ state }: { state: StockState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-4 py-3 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** 原価・理由・棚番は残したまま、シリアル（か数）だけを空にして、続けて入れられるようにする */
export function StockForm(p: {
  modelId: number;
  jan: string;
  serialRequired: boolean;
  keepBox: boolean;
  lastCost: number | null;
  hasOpen: boolean;
  reasons: [string, string][];
  /** 「この月の末にはもうあった」と選べる月（YYYY-MM-01）。空なら出さない */
  months: string[];
}) {
  const [state, action, pending] = useActionState<StockState, FormData>(manualStockAction, null);
  const [v, setV] = useState({ cost: p.lastCost === null ? "" : String(p.lastCost), reason: "", note: "", box: "", code: "", held: "", separate: false });
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));
  const codeRef = useRef<HTMLInputElement>(null);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) set({ code: "" });
  }
  useEffect(() => {
    if (!state) return;
    beep(state.ok);
    codeRef.current?.focus();
    codeRef.current?.select();
  }, [state]);

  return (
    <form
      action={action}
      onSubmit={(e) => {
        // React は action のあとに欄を元に戻し、選んだ理由や印が消えて見える。続けて入れるので、戻させない
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="modelId" value={p.modelId} />
      <input type="hidden" name="jan" value={p.jan} />
      <div className="flex flex-wrap items-end gap-3">
        <label className={field}>
          1個の原価（税抜・円）
          <input name="cost" inputMode="numeric" autoComplete="off" value={v.cost} onChange={(e) => set({ cost: e.target.value })} className={`${input} w-36 text-right font-mono`} />
        </label>
        <label className={field}>
          理由
          <select name="reason" value={v.reason} onChange={(e) => set({ reason: e.target.value })} className={input}>
            <option value="">選んでください</option>
            {p.reasons.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {p.months.length > 0 && (
          <label className={field}>
            前の月の末に、もうあったか
            <select name="held" value={v.held} onChange={(e) => set({ held: e.target.value })} className={input}>
              <option value="">選んでください</option>
              {p.months.map((m) => (
                <option key={m} value={m}>
                  {m.slice(0, 7)} の末にあった
                </option>
              ))}
              <option value="none">なかった（そのあとに手に入れた）</option>
            </select>
          </label>
        )}
        <label className={`${field} min-w-48 flex-1`}>
          メモ（なくてもよい）
          <input name="note" maxLength={200} autoComplete="off" value={v.note} onChange={(e) => set({ note: e.target.value })} className={input} />
        </label>
      </div>
      <p className="text-sm text-stone-600">
        {p.lastCost === null ? "この型番は仕入れの記録がないので、原価を入れてください。" : "原価は、直近の仕入れの1個分（送料などを含む）を入れてあります。ちがえば直してください。"}
      </p>
      {p.hasOpen && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="separate" checked={v.separate} onChange={(e) => set({ separate: e.target.checked })} className="h-5 w-5" />
          上の仕入れとは別の部品です
        </label>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {p.keepBox && (
          <label className={field}>
            元箱の棚番
            <input name="box" placeholder="例 B-07" autoComplete="off" value={v.box} onChange={(e) => set({ box: e.target.value })} className={`${input} w-32 font-mono`} />
          </label>
        )}
        <label className={`${field} ${p.serialRequired ? "min-w-48 flex-1" : ""}`}>
          {p.serialRequired ? "シリアル（バーコードを1個ずつ読む）" : "数"}
          <input
            ref={codeRef}
            name={p.serialRequired ? "serial" : "qty"}
            inputMode={p.serialRequired ? undefined : "numeric"}
            autoComplete="off"
            spellCheck={false}
            value={v.code}
            onChange={(e) => set({ code: e.target.value })}
            className={`${input} font-mono text-lg ${p.serialRequired ? "" : "w-24 text-right"}`}
          />
        </label>
        <button type="submit" disabled={pending} className="h-12 rounded-md bg-blue-800 px-5 font-bold text-white disabled:opacity-60">
          在庫に入れる
        </button>
      </div>
      {state && !state.ok && state.digitsHint && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="digitsOnly" className="h-5 w-5" />
          数字だけのシリアル（JAN の形でも、シリアルとして入れる）
        </label>
      )}
      <Message state={state} />
    </form>
  );
}

/** 登録ごと取り消す。まちがえて押さないように、印を付けてから押す */
export function CancelStock({ id }: { id: number }) {
  const [state, action, pending] = useActionState<StockState, FormData>(manualStockAction, null);
  const [sure, setSure] = useState(false);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="cancelId" value={id} />
      <label className="flex items-center gap-1">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="h-5 w-5" />
        取り消す
      </label>
      {sure && (
        <button type="submit" disabled={pending} className="text-red-800 underline disabled:opacity-60">
          実行
        </button>
      )}
      <Message state={state} />
    </form>
  );
}
