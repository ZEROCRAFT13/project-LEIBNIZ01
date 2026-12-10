"use client";

import { useActionState, useState, type ReactNode } from "react";
import { adsAction, type AdsState } from "@/app/settings/amazon-ads/actions";

function Message({ state }: { state: AdsState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

export function AdsSyncButton({ children }: { children: ReactNode }) {
  const [state, action, pending] = useActionState<AdsState, FormData>(adsAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value="sync" />
      <button type="submit" disabled={pending} className="h-11 self-start rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60">
        {pending ? "読み込んでいます…" : children}
      </button>
      <Message state={state} />
    </form>
  );
}

export function AdsProfileForm({ profiles }: { profiles: { profileId: string; name: string }[] }) {
  const [state, action, pending] = useActionState<AdsState, FormData>(adsAction, null);
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <input type="hidden" name="op" value="profile" />
      {profiles.map((p) => (
        <label key={p.profileId} className="flex items-center gap-2">
          <input type="radio" name="profileId" value={p.profileId} required className="h-5 w-5" />
          {p.name || "（名前なし）"} <span className="font-mono text-stone-600">{p.profileId}</span>
        </label>
      ))}
      <button type="submit" disabled={pending} className="h-11 self-start rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
        このプロファイルにする
      </button>
      <Message state={state} />
    </form>
  );
}

export function AdsDisconnectButton() {
  const [state, action, pending] = useActionState<AdsState, FormData>(adsAction, null);
  const [sure, setSure] = useState(false);
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <input type="hidden" name="op" value="disconnect" />
      <label className="flex items-center gap-2">
        <input type="checkbox" name="sure" value="1" checked={sure} onChange={(e) => setSure(e.target.checked)} className="h-5 w-5" />
        Amazon 広告との接続を解除する（読み込んだ実績は残ります）
      </label>
      <button type="submit" disabled={pending || !sure} className="h-11 self-start rounded-md border border-red-800 px-4 font-bold text-red-800 disabled:opacity-60">
        接続を解除
      </button>
      <Message state={state} />
    </form>
  );
}
