"use client";

import { useActionState } from "react";
import { checkFreeeAction, disconnectFreeeAction, type FreeeState } from "@/app/settings/freee/actions";

function Message({ state }: { state: FreeeState }) {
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

/** 接続の確認（勘定科目と口座を読んでみる） */
export function CheckFreeeButton() {
  const [state, action, pending] = useActionState<FreeeState, FormData>(checkFreeeAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <button type="submit" disabled={pending} className="h-11 rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60">
        {pending ? "確かめています…" : "接続を確かめる"}
      </button>
      <Message state={state} />
    </form>
  );
}

/** 接続を解除する（チェックを入れてから） */
export function DisconnectFreeeButton() {
  const [state, action, pending] = useActionState<FreeeState, FormData>(disconnectFreeeAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="sure" required className="h-5 w-5" />
        解除すると、記帳や明細の読み込みが止まることを確かめた
      </label>
      <button type="submit" disabled={pending} className="h-11 rounded-md border border-red-800 px-4 font-bold text-red-800 disabled:opacity-60">
        {pending ? "解除しています…" : "接続を解除する"}
      </button>
      <Message state={state} />
    </form>
  );
}
