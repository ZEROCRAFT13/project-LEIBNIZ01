"use client";

import { startTransition, useActionState, useState } from "react";
import { saveSignaturesAction } from "./actions";

const area = "rounded-md border border-[#cfcfc8] bg-white px-3 py-2 font-mono text-sm leading-6";

/** 返信の署名（メール用・Amazon 用）。フォームを action で送ると入力が初期値に戻るので、自分で集めて送る */
export function SignatureForm({ gmail, amazon, brand }: { gmail: string; amazon: string; brand: string }) {
  const [g, setG] = useState(gmail);
  const [a, setA] = useState(amazon);
  const [state, action, pending] = useActionState(saveSignaturesAction, null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("gmail", g);
        fd.set("amazon", a);
        startTransition(() => action(fd));
      }}
      className="flex flex-col gap-4"
    >
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-bold">メール用（Gmail で届いた問い合わせ）</span>
        <textarea value={g} onChange={(e) => setG(e.target.value)} rows={6} maxLength={500} className={area} placeholder={`――――――――\n${brand} サポート\nsupport@…\nhttps://…`} />
      </label>
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-bold">Amazon 用（購入者とのメッセージ）</span>
        <textarea value={a} onChange={(e) => setA(e.target.value)} rows={4} maxLength={500} className={area} placeholder={`――――――――\n${brand} サポート`} />
        <span className="text-xs text-stone-600">Amazon の決まりで、URL・メールアドレス・電話番号は書けません（書くと保存できません）。</span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
          {pending ? "保存しています…" : "保存"}
        </button>
        {state && (
          <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
