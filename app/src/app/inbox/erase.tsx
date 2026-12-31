"use client";

import { useState, useTransition } from "react";
import { eraseCustomerAction } from "./actions";

const btn = "inline-flex min-h-9 items-center rounded-md border px-3.5 text-sm font-medium disabled:opacity-60";

/** お客様から削除を頼まれたとき：メールアドレスとやり取りを消す（元に戻せないので、確かめてから） */
export function EraseCustomer({ id }: { id: number }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  if (!confirming) {
    return (
      <details className="text-sm text-stone-700">
        <summary className="cursor-pointer">例外の操作</summary>
        <button type="button" onClick={() => setConfirming(true)} className={`${btn} mt-2 border-[#cfcfc8] bg-white text-stone-900`}>
          このお客様の個人情報を消す
        </button>
      </details>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md bg-[#fdebd9] px-3 py-2.5 text-sm leading-6 text-[#7a2e05]">
      <p>
        ふだんは使いません。お客様から頼まれて、例外として対応すると決めたときだけ使います。メールアドレスと、製品のページでのやり取り（ほかの製品の分も）を消します。<strong>元には戻せません。</strong>製品登録と保証は残りますが、お客様はログインできなくなります。先に、消すことをお客様に返信してください。
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await eraseCustomerAction(id).catch(() => ({ ok: false, message: "消せませんでした。もう一度お試しください。" }));
              if (!r.ok) setError(r.message);
            })
          }
          className={`${btn} border-[#8a1c12] bg-[#8a1c12] text-white`}
        >
          {pending ? "消しています…" : "消す"}
        </button>
        <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={`${btn} border-[#cfcfc8] bg-white text-stone-900`}>
          やめる
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
