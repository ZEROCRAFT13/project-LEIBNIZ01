"use client";

import { useActionState } from "react";
import { syncFinanceNowAction, type FinanceState } from "@/app/finance/actions";

/** Amazon から入金と取引を今すぐ取り込む（まとまりが多いと1分ほどかかる） */
export function SyncFinanceButton({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState<FinanceState, FormData>(syncFinanceNowAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-2">
      <button
        type="submit"
        disabled={pending || disabled}
        className="h-11 rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60"
      >
        {pending ? "取り込んでいます…（1分ほど）" : "Amazon から今すぐ取り込む"}
      </button>
      {disabled && (
        <p className="text-sm text-stone-600">この環境には Amazon の鍵がないため取り込めません（取り込むのは本番だけです）。</p>
      )}
      {state && (
        <p
          role={state.ok ? "status" : "alert"}
          className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}
        >
          {state.message}
        </p>
      )}
    </form>
  );
}
