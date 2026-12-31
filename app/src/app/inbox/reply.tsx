"use client";

import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useState } from "react";
import { discardReplyAction, requestDraftAction, saveReplyAction, sendReplyAction, type ReplyState } from "./actions";

const btn = "inline-flex min-h-9 items-center rounded-md border px-3.5 text-sm font-medium disabled:opacity-60";

/**
 * 返信を書く欄。「下書きを保存」は送らない。「承認して送る」は確かめの一手間を挟んでから、押した人の承認で送る（ルール4）。
 * フォームを action で送ると入力が初期値に戻るので、自分で中身を集めて送る
 */
export function ReplyBox({
  id,
  from,
  via,
  toLabel,
  draft,
  canSend,
  canAskAi,
  signature,
  aiJob,
}: {
  id: number;
  from: string | null;
  /** 返信の届き方：メール（Gmail・Amazon）、製品・注文のページ、LINE */
  via: "mail" | "page" | "line";
  toLabel: string;
  draft: { status: "draft" | "approved"; text: string; sendError: string | null; byAi: boolean } | null;
  canSend: boolean;
  canAskAi: boolean;
  signature: string;
  aiJob: { status: "queued" | "claimed" | "done" | "failed"; error: string | null; stale: boolean } | null;
}) {
  const [text, setText] = useState(draft?.text ?? "");
  const [confirming, setConfirming] = useState(false);
  const [saved, saveAction, saving] = useActionState(saveReplyAction, null);
  const [sent, sendAction, sending] = useActionState(sendReplyAction, null);
  const [discarded, discardAction, discarding] = useActionState(discardReplyAction, null);
  const [asked, askAction, asking] = useActionState(requestDraftAction, null);
  const resume = draft?.status === "approved";
  const busy = saving || sending || discarding || asking;
  const aiWorking = !draft && (aiJob?.status === "queued" || aiJob?.status === "claimed");
  const router = useRouter();
  // ローカルLLMが下書きを作っているあいだは、5秒ごとに読み直す（できたら返信の欄に入る）。
  // 自分で書き始めたら読み直さない（書いた文が消えないように。保存すれば AI の下書きは入らない）
  const typing = text.trim() !== "";
  useEffect(() => {
    if (!aiWorking || typing) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [aiWorking, typing, router]);
  const run = (fn: (fd: FormData) => void, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("id", String(id));
    fd.set("text", text);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    startTransition(() => fn(fd));
  };
  const last: ReplyState = sent ?? saved ?? discarded ?? (asked && !asked.ok ? asked : null);

  return (
    <div className="flex flex-col gap-2">
      {draft?.byAi && !resume && (
        <p className="rounded-md bg-[#f3e9d6] px-3 py-2 text-sm text-[#5e4210]">
          ローカルLLM が作った下書きです。事実（症状・日付・注文）と約束（返金・交換・修理）が正しいかを確かめ、直してから送ってください。
        </p>
      )}
      {aiWorking && (
        <p className="text-sm text-stone-700">
          {aiJob?.stale
            ? "ローカルLLM が仕事を取りに来ていません。サーバーが止まっているかもしれません（設定 → ローカルLLM で様子を見られます）。返信は自分で書けます。"
            : "ローカルLLM が下書きを作っています（数十秒）。できたら、ここに入ります。"}
        </p>
      )}
      {!draft && aiJob?.status === "failed" && aiJob.error && <p className="text-sm text-stone-600">AI の下書き：{aiJob.error}</p>}
      <label className="flex flex-col gap-1.5 text-sm">
        <span className="font-bold">返信</span>
        <textarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setConfirming(false);
          }}
          readOnly={resume}
          rows={8}
          maxLength={via === "line" ? 5000 : 10_000}
          className="rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm leading-7 read-only:bg-stone-100"
          placeholder="お客様への返信を書きます。保存しても、「承認して送る」を押すまでは送りません。"
        />
      </label>
      {via === "line" ? (
        <p className="text-xs text-stone-600">「承認して送る」を押すと、お客様の LINE のトークに届きます。1通ごとに、LINE 公式アカウントの今月の通数を1つ使います。署名は付きません。</p>
      ) : via === "page" ? (
        <p className="text-xs text-stone-600">
          「承認して送る」を押すと、お客様の製品のページに出ます。返信があることだけを知らせるメールも、お客様に送ります（本文は入れません）。署名は付きません。
        </p>
      ) : signature.trim() ? (
        <details className="text-xs text-stone-600">
          <summary className="cursor-pointer">送るときに、最後に署名を付けます（<a href="/settings/inbox">設定 → 受信箱</a>）</summary>
          <div className="mt-1 whitespace-pre-line rounded border border-stone-200 bg-stone-50 p-2 font-mono leading-5">{signature}</div>
        </details>
      ) : (
        <p className="text-xs text-stone-600">
          署名は付きません。<a href="/settings/inbox">設定 → 受信箱</a> で決めると、送るときに最後に付けます。
        </p>
      )}
      {via === "mail" && <p className="text-xs text-stone-600">
        差出人 <span className="font-mono">{from}</span> → {toLabel}。同じスレッドに返信します。
      </p>}
      {draft?.sendError && <p className="text-sm text-[#8a1c12]">前回：{draft.sendError}</p>}
      {resume && <p className="text-sm text-[#7a2e05]">送る途中で止まった返信です。「承認して送る」を押すと、送れていたかを確かめてから送ります（二重には送りません）。</p>}
      {!canSend && (
        <p className="text-sm text-[#7a2e05]">
          {via === "line" ? (
            "この環境では LINE をつないでいないので、送れません。下書きは保存できます。"
          ) : (
            <>
              Gmail に送信の許可がありません。<a href="/settings/gmail">設定 → Gmail</a> で「Gmail につなぎ直す」を押し、送信も許可してください。下書きは保存できます。
            </>
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!resume && (
          <button type="button" disabled={busy || !text.trim()} onClick={() => run(saveAction)} className={`${btn} border-[#cfcfc8] bg-white text-stone-900`}>
            {saving ? "保存しています…" : "下書きを保存"}
          </button>
        )}
        {!confirming ? (
          <button
            type="button"
            disabled={busy || !canSend || !text.trim()}
            onClick={() => setConfirming(true)}
            className={`${btn} border-blue-800 bg-blue-800 text-white`}
          >
            承認して送る
          </button>
        ) : (
          <span className="flex flex-wrap items-center gap-2 rounded-md bg-[#e6ecfc] px-3 py-1.5 text-sm">
            この内容でお客様に送ります。
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirming(false);
                run(sendAction, resume ? { resume: "1" } : {});
              }}
              className={`${btn} border-blue-800 bg-blue-800 text-white`}
            >
              {sending ? "送っています…" : "送る"}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className={`${btn} border-[#cfcfc8] bg-white text-stone-900`}>
              やめる
            </button>
          </span>
        )}
        {!draft && canAskAi && !aiWorking && (
          <button type="button" disabled={busy} onClick={() => run(askAction)} className={`${btn} border-[#cfcfc8] bg-white text-stone-900`}>
            {asking ? "頼んでいます…" : "AI に下書きを頼む"}
          </button>
        )}
        {draft && !resume && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              run(discardAction);
              setText("");
            }}
            className={`${btn} border-[#cfcfc8] bg-white text-stone-900`}
          >
            下書きを破棄
          </button>
        )}
        {sending && <span className="text-sm text-stone-600">送っています…</span>}
      </div>
      {last && (
        <p role={last.ok ? "status" : "alert"} className={`text-sm ${last.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {last.message}
        </p>
      )}
    </div>
  );
}
