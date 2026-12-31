"use client";

import { startTransition, useActionState, useState } from "react";
import { saveLineAckAction, saveSignaturesAction } from "./actions";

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

/** LINE でお問い合わせが届いたときに、自動で返す定型の案内 */
export function LineAckForm({ value, example, max, canEdit }: { value: string; example: string; max: number; canEdit: boolean }) {
  const [text, setText] = useState(value);
  const [state, action, pending] = useActionState(saveLineAckAction, null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(() => action(text));
      }}
      className="flex flex-col gap-3"
    >
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-bold">自動で返す案内</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} readOnly={!canEdit} rows={7} maxLength={max} className={area} placeholder="空のあいだは、自動では何も返しません。" />
      </label>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
            {pending ? "保存しています…" : "この文を承認して保存"}
          </button>
          {!text.trim() && (
            <button type="button" onClick={() => setText(example)} className="inline-flex min-h-10 items-center rounded-md border border-[#cfcfc8] bg-white px-4 text-sm font-medium">
              例文を入れる
            </button>
          )}
          {state && (
            <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
              {state.message}
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-stone-600">自動でお客様に届く文なので、変えられるのは代表・管理だけです。</p>
      )}
    </form>
  );
}
