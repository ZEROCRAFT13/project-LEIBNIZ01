"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Card } from "@/components/ui";
import type { OrderInquiry } from "@/lib/order-page-calc";
import { Thread } from "../[mgmtNo]/inquiry";
import { FAILED, input, plain, primary } from "../[mgmtNo]/style";
import { orderInquiryAction, postOrderInquiryAction, sendOrderCodeAction, verifyOrderCodeAction } from "./actions";

/** ご注文についてのお問い合わせ。注文のメールアドレスに届く確認コードで、ご本人と確かめてから書く */
export function OrderInquiryCard({ token, inquiry, reload }: { token: string; inquiry: NonNullable<OrderInquiry>; reload: () => void }) {
  return (
    <Card title="お問い合わせ">
      <div className="flex flex-col gap-4 px-5 py-4 leading-7">
        {inquiry.signedIn ? (
          <Thread load={() => orderInquiryAction(token)} send={(text) => postOrderInquiryAction(token, text)} hint="ご注文について、ご質問やご連絡を書いてください。" />
        ) : (
          <CodeForm token={token} sendTo={inquiry.sendTo} onDone={reload} />
        )}
      </div>
    </Card>
  );
}

function CodeForm({ token, sendTo, onDone }: { token: string; sendTo: string; onDone: () => void }) {
  const [sent, setSent] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      try {
        const r = sent ? await verifyOrderCodeAction(token, code, agreed) : await sendOrderCodeAction(token);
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
      className="flex flex-col gap-4"
    >
      {sent ? (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="font-bold">確認コード</span>
            <span className="break-all text-sm leading-6 text-stone-600">{sendTo} に送りました。届いた6桁の数字を、10分以内に入れてください。</span>
            <input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" maxLength={10} className={`${input} font-mono tracking-widest`} />
          </label>
          <button type="submit" disabled={pending} className={primary}>
            {pending ? "確かめています…" : "次へ"}
          </button>
          <button type="button" disabled={pending} onClick={() => setSent(false)} className={plain}>
            もう一度送る
          </button>
        </>
      ) : (
        <>
          <p className="break-all text-sm leading-6 text-stone-700">
            ご注文についてのお問い合わせを、ここからお送りいただけます。はじめに、ご注文のメールアドレス（{sendTo}）に確認コードを送り、ご本人と確かめます。
          </p>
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
      )}
      {error && (
        <p role="alert" className="text-sm leading-6 text-[#8a1c12]">
          {error}
        </p>
      )}
    </form>
  );
}
