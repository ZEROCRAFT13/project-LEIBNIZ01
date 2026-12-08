"use client";

import { useActionState, useState } from "react";
import { closeMonthAction, type CloseState } from "@/app/finance/inventory/actions";

/** 終わった月を、今の評価で締める */
export function CloseMonthForm({ month }: { month: string }) {
  const [state, action, pending] = useActionState<CloseState, FormData>(closeMonthAction, null);
  const [sure, setSure] = useState(false);
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <input type="hidden" name="month" value={month} />
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-1 h-5 w-5" />
        {month.slice(0, 7)} を、今の評価で締める（締めたら変えられません。月の初めを過ぎていると、その後の入荷・組立も入ります）
      </label>
      <button type="submit" disabled={pending || !sure} className="h-11 self-start rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
        締める
      </button>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
          {state.message}
        </p>
      )}
    </form>
  );
}
