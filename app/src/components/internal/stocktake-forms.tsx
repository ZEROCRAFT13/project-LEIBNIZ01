"use client";

import { useActionState, useState, type ReactNode } from "react";
import { stocktakeAction, type StocktakeState } from "@/app/internal/stocktake/actions";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";

function Message({ state }: { state: StocktakeState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** バーコードを読む（読んだら欄を空にして、続けて読めるようにする） */
export function StocktakeScan() {
  const [state, action, pending] = useActionState<StocktakeState, FormData>(stocktakeAction, null);
  return (
    <form key={state?.at ?? 0} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value="scan" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium">
          部品のバーコード（シリアル、シリアルのない部品は JAN）
          <input name="code" autoFocus autoComplete="off" className={`${input} font-mono`} />
        </label>
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          読む
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 1つの操作のボタン（始める・あった・紛失・締める）。confirm を渡すと、チェックを入れてから押す */
export function StocktakeButton({ op, id, children, confirm, tone = "plain" }: { op: string; id?: number; children: ReactNode; confirm?: string; tone?: "plain" | "primary" | "link" }) {
  const [state, action, pending] = useActionState<StocktakeState, FormData>(stocktakeAction, null);
  const [sure, setSure] = useState(!confirm);
  const cls =
    tone === "primary"
      ? "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60"
      : tone === "link"
        ? "text-sm text-blue-800 underline disabled:opacity-60"
        : "h-11 rounded-md border border-stone-400 px-4 disabled:opacity-60";
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value={op} />
      {id !== undefined && <input type="hidden" name="id" value={id} />}
      {confirm && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="h-5 w-5" />
          {confirm}
        </label>
      )}
      <button type="submit" disabled={pending || !sure} className={`${cls} self-start`}>
        {children}
      </button>
      <Message state={state} />
    </form>
  );
}
