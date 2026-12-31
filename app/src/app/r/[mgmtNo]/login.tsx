"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { sendCodeAction, verifyCodeAction } from "./actions";
import { FAILED, input, plain, primary } from "./style";

/** お客様の本人確認：メールアドレス → 確認コード。製品登録とお問い合わせで使う。済んだら onDone で中身を読み直す */
export function EmailLogin({ mgmtNo, serial, onDone }: { mgmtNo: string; serial: string | null; onDone: () => void }) {
  const [sent, setSent] = useState(false);
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const submit = () =>
    start(async () => {
      try {
        const r = sent ? await verifyCodeAction(mgmtNo, serial, email, code, agreed) : await sendCodeAction(mgmtNo, serial, email);
        setError(r.ok ? "" : r.message);
        if (!r.ok) return;
        if (sent) return onDone();
        setCode("");
        setSent(true);
      } catch {
        setError(FAILED);
      }
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex flex-col gap-4 leading-7"
    >
      {!sent ? (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="font-bold">メールアドレス</span>
            <span className="text-sm leading-6 text-stone-600">6桁の確認コードを送ります。</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" className={input} />
          </label>
          <label className="flex items-start gap-2.5 text-sm leading-6">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required className="mt-1 size-5 shrink-0" />
            <span>
              <Link href="/r/privacy" target="_blank" className="text-blue-800 underline">
                個人情報の取り扱い
              </Link>
              に同意します
            </span>
          </label>
          <button type="submit" disabled={pending} className={primary}>
            {pending ? "送っています…" : "確認コードを送る"}
          </button>
        </>
      ) : (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="font-bold">確認コード</span>
            <span className="break-words text-sm leading-6 text-stone-600">{email} に送りました。届いた6桁の数字を、10分以内に入れてください。</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" maxLength={10} className={`${input} font-mono tracking-widest`} />
          </label>
          <button type="submit" disabled={pending} className={primary}>
            {pending ? "確かめています…" : "次へ"}
          </button>
          <p className="text-sm leading-6 text-stone-600">届かないときは、迷惑メールのフォルダも見てください。</p>
          <button type="button" disabled={pending} onClick={() => setSent(false)} className={plain}>
            アドレスを直す・もう一度送る
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm leading-6 text-[#8a1c12]">
          {error}
        </p>
      )}
    </form>
  );
}
