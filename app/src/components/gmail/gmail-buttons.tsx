"use client";

import { useActionState, useState } from "react";
import { disconnectGmailAction, readGmailNowAction, readMailWithAiAction, type GmailState } from "@/app/settings/gmail/actions";

function Message({ state }: { state: GmailState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** 今すぐ読む（最近3日・14日・60日） */
export function ReadGmailButtons() {
  const [state, action, pending] = useActionState<GmailState, FormData>(readGmailNowAction, null);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {(["3", "14", "60"] as const).map((d) => (
          <form key={d} action={action}>
            <input type="hidden" name="days" value={d} />
            <button type="submit" disabled={pending} className="h-11 rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60">
              {pending ? "読んでいます…" : `最近${d}日のメールを今すぐ読む`}
            </button>
          </form>
        ))}
      </div>
      <Message state={state} />
    </div>
  );
}

/** 接続を解除する（チェックを入れてから） */
export function DisconnectGmailButton() {
  const [state, action, pending] = useActionState<GmailState, FormData>(disconnectGmailAction, null);
  const [sure, setSure] = useState(false);
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <label className="flex items-center gap-2">
        <input type="checkbox" name="sure" value="1" checked={sure} onChange={(e) => setSure(e.target.checked)} className="h-5 w-5" />
        Gmail との接続を解除する（注文確認メールを読まなくなります）
      </label>
      <button type="submit" disabled={pending || !sure} className="h-11 self-start rounded-md border border-red-800 px-4 font-bold text-red-800 disabled:opacity-60">
        接続を解除
      </button>
      <Message state={state} />
    </form>
  );
}

/** 読めなかったメールを、ローカルLLMに読ませる */
export function ReadWithAiButton({ id, again }: { id: number; again: boolean }) {
  const [state, action, pending] = useActionState<GmailState, FormData>(readMailWithAiAction, null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className="h-9 rounded-md border border-stone-400 px-3 text-sm disabled:opacity-60">
        {again ? "ローカルLLMでもう一度読む" : "ローカルLLMで読む"}
      </button>
      <Message state={state} />
    </form>
  );
}
