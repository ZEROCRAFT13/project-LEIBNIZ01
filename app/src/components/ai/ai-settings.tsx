"use client";

import { useActionState, type ReactNode } from "react";
import { aiSettingAction, type AiState } from "@/app/settings/ai/actions";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";

function Message({ state }: { state: AiState }) {
  if (!state) return null;
  return (
    <div role={state.ok ? "status" : "alert"} className={`flex flex-col gap-2 rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      <p>{state.message}</p>
      {state.token && <code className="block break-all rounded bg-white px-2 py-1 font-mono text-stone-900 select-all">{state.token}</code>}
    </div>
  );
}

export function IssueWorkerForm() {
  const [state, action, pending] = useActionState<AiState, FormData>(aiSettingAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value="issue" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          サーバーの名前
          <input name="name" required placeholder="zc-llm01" autoComplete="off" className={`${input} font-mono`} />
        </label>
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          登録して合言葉を出す
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function AiButton({ op, id, tone = "plain", children }: { op: string; id?: number; tone?: "plain" | "primary" | "danger"; children: ReactNode }) {
  const [state, action, pending] = useActionState<AiState, FormData>(aiSettingAction, null);
  const cls =
    tone === "primary"
      ? "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60"
      : tone === "danger"
        ? "h-10 rounded-md border border-red-800 px-3 text-sm text-red-800 disabled:opacity-60"
        : "h-10 rounded-md border border-stone-400 px-3 text-sm text-stone-800 disabled:opacity-60";
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="op" value={op} />
      {id !== undefined && <input type="hidden" name="id" value={id} />}
      <button type="submit" disabled={pending} className={cls}>
        {children}
      </button>
      {state && <p className={`text-sm ${state.ok ? "text-green-900" : "text-red-900"}`}>{state.message}</p>}
    </form>
  );
}
