"use client";

import { useActionState } from "react";
import { manualExpenseAction, type ManualExpenseState } from "@/app/finance/expenses/actions";

function Message({ state }: { state: ManualExpenseState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** 手入力の経費を入れる */
export function ManualExpenseForm({ categories, today }: { categories: { id: number; name: string }[]; today: string }) {
  const [state, action, pending] = useActionState<ManualExpenseState, FormData>(manualExpenseAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          日付
          <input type="date" name="spentOn" required max={today} defaultValue={today} className="h-11 rounded-md border border-stone-400 px-3" />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          区分
          <select name="categoryId" required defaultValue="" className="h-11 rounded-md border border-stone-400 bg-white px-3">
            <option value="" disabled>
              選ぶ
            </option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          払った額（円）
          <input name="amount" required inputMode="numeric" autoComplete="off" className="h-11 w-36 rounded-md border border-stone-400 px-3 text-right font-mono" />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium">
          メモ（人の名前は書かない。例：外注A 12月分）
          <input name="memo" maxLength={200} autoComplete="off" className="h-11 rounded-md border border-stone-400 px-3" />
        </label>
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          入れる
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 手入力の経費を消す */
export function RemoveManualExpense({ id }: { id: number }) {
  const [state, action, pending] = useActionState<ManualExpenseState, FormData>(manualExpenseAction, null);
  return (
    <form action={action} className="inline">
      <input type="hidden" name="op" value="remove" />
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className="text-sm text-red-800 underline">
        消す
      </button>
      {state && !state.ok && <span className="ml-2 text-sm text-red-900">{state.message}</span>}
    </form>
  );
}
