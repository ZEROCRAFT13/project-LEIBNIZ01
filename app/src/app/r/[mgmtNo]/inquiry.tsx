"use client";

import { useEffect, useState, useTransition } from "react";
import { Card } from "@/components/ui";
import { ymdHm } from "@/lib/format";
import type { InquiryMessage } from "@/lib/pii/page-inquiry";
import { inquiryAction, postInquiryAction } from "./actions";
import { EmailLogin } from "./login";
import { FAILED, input, primary } from "./style";

/** お問い合わせ：メールアドレスを確かめた方が書く。返信は人が確かめて送り、ここに出る */
export function InquiryCard({ mgmtNo, serial, signedIn, reload }: { mgmtNo: string; serial: string | null; signedIn: boolean; reload: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <Card title="お問い合わせ">
      <div className="flex flex-col gap-4 px-5 py-4 leading-7">
        {signedIn ? (
          <Thread load={() => inquiryAction(mgmtNo, serial)} send={(text) => postInquiryAction(mgmtNo, serial, text)} hint="故障のときは、いつから・どんな様子かを書いてください。" />
        ) : (
          <>
            <p>この製品の使い方・故障・個人情報の取り扱いについてのお問い合わせを、ここからお送りいただけます。返信も、このページに出ます。</p>
            {asking ? (
              <EmailLogin mgmtNo={mgmtNo} serial={serial} onDone={reload} />
            ) : (
              <button type="button" onClick={() => setAsking(true)} className={primary}>
                お問い合わせを書く
              </button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

type Sent = { ok: true } | { ok: false; message: string };

/** これまでのやり取りと、書く欄（注文の進み具合のページでも使う） */
export function Thread({ load: read, send: post, hint }: { load: () => Promise<InquiryMessage[] | null>; send: (text: string) => Promise<Sent>; hint: string }) {
  const [messages, setMessages] = useState<InquiryMessage[] | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();

  const load = async () => {
    const r = await read();
    if (r) setMessages(r);
  };
  useEffect(() => {
    start(() => load().catch(() => setNote({ ok: false, message: "これまでのやり取りを読み込めませんでした。ページを開き直してください。" })));
    // 開いたときに1回だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = () =>
    start(async () => {
      try {
        const r = await post(text);
        setNote(r.ok ? { ok: true, message: "お問い合わせを受けました。返信は、このページに出ます。メールでもお知らせします。" } : r);
        if (!r.ok) return;
        setText("");
        await load();
      } catch {
        setNote({ ok: false, message: FAILED });
      }
    });

  return (
    <>
      {messages && messages.length > 0 && (
        <ol aria-label="これまでのやり取り" className="flex flex-col gap-3">
          {messages.map((m) => (
            <li key={m.id} className={`flex max-w-[88%] flex-col gap-1 ${m.mine ? "items-end self-end" : "items-start"}`}>
              <span className="text-xs text-stone-600">
                {m.mine ? "お客様" : "サポート"}・{ymdHm(new Date(m.at))}
              </span>
              <span className={`whitespace-pre-line break-words rounded-lg px-3.5 py-2.5 text-sm leading-7 ${m.mine ? "bg-[#e6ecfc]" : "border border-stone-300 bg-white"}`}>{m.text}</span>
            </li>
          ))}
        </ol>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        className="flex flex-col gap-3"
      >
        <label className="flex flex-col gap-1.5">
          <span className="font-bold">お問い合わせの内容</span>
          <span className="text-sm leading-6 text-stone-600">{hint}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} required rows={5} maxLength={2000} className={`${input} py-2 text-base leading-7`} />
        </label>
        <button type="submit" disabled={pending} className={primary}>
          {pending ? "お待ちください…" : "送る"}
        </button>
        {note && (
          <p role={note.ok ? "status" : "alert"} className={`text-sm leading-6 ${note.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
            {note.message}
          </p>
        )}
      </form>
    </>
  );
}
