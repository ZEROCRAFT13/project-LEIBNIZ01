"use client";

import { useActionState } from "react";
import { syncStatementsNowAction, toggleWalletableAction, type StatementState } from "@/app/finance/statements/actions";

function Message({ state }: { state: StatementState }) {
  if (!state) return null;
  return (
    <p
      role={state.ok ? "status" : "alert"}
      className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}
    >
      {state.message}
    </p>
  );
}

/** freee から今すぐ読む（口座が多いと少しかかる） */
export function SyncStatementsButton({ disabled, reason }: { disabled: boolean; reason: string | null }) {
  const [state, action, pending] = useActionState<StatementState, FormData>(syncStatementsNowAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-2">
      <button
        type="submit"
        disabled={pending || disabled}
        className="h-11 rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60"
      >
        {pending ? "読んでいます…" : "freee から今すぐ読む"}
      </button>
      {disabled && reason && <p className="text-sm text-stone-600">{reason}</p>}
      <Message state={state} />
    </form>
  );
}

/** 口座の明細を読む・読まない */
export function WalletableToggle({ id, enabled }: { id: number; enabled: boolean }) {
  const [state, action, pending] = useActionState<StatementState, FormData>(toggleWalletableAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="enabled" value={enabled ? "0" : "1"} />
      <button type="submit" disabled={pending} className="text-sm text-blue-800 underline disabled:opacity-60">
        {enabled ? "読まないようにする" : "読む"}
      </button>
      {state && !state.ok && <Message state={state} />}
    </form>
  );
}
