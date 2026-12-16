"use client";

import { startTransition, useActionState, useState } from "react";
import { discardReplyAction, saveReplyAction, sendReplyAction, type ReplyState } from "./actions";

const btn = "inline-flex min-h-9 items-center rounded-md border px-3.5 text-sm font-medium disabled:opacity-60";

/**
 * 返信を書く欄。「下書きを保存」は送らない。「承認して送る」は確かめの一手間を挟んでから、押した人の承認で送る（ルール4）。
 * フォームを action で送ると入力が初期値に戻るので、自分で中身を集めて送る
 */
export function ReplyBox({
  id,
  from,
  toLabel,
  draft,
  canSend,
}: {
  id: number;
  from: string;
  toLabel: string;
  draft: { status: "draft" | "approved"; text: string; sendError: string | null } | null;
  canSend: boolean;
}) {
  const [text, setText] = useState(draft?.text ?? "");
  const [confirming, setConfirming] = useState(false);
  const [saved, saveAction, saving] = useActionState(saveReplyAction, null);
  const [sent, sendAction, sending] = useActionState(sendReplyAction, null);
  const [discarded, discardAction, discarding] = useActionState(discardReplyAction, null);
  const resume = draft?.status === "approved";
  const busy = saving || sending || discarding;
  const run = (fn: (fd: FormData) => void, extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("id", String(id));
    fd.set("text", text);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    startTransition(() => fn(fd));
  };
  const last: ReplyState = sent ?? saved ?? discarded;

  return (
    <div className="flex flex-col gap-2">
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
          maxLength={10_000}
          className="rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm leading-7 read-only:bg-stone-100"
          placeholder="お客様への返信を書きます。保存しても、「承認して送る」を押すまでは送りません。"
        />
      </label>
      <p className="text-xs text-stone-600">
        差出人 <span className="font-mono">{from}</span> → {toLabel}。同じスレッドに返信します。
      </p>
      {draft?.sendError && <p className="text-sm text-[#8a1c12]">前回：{draft.sendError}</p>}
      {resume && <p className="text-sm text-[#7a2e05]">送る途中で止まった返信です。「承認して送る」を押すと、送れていたかを確かめてから送ります（二重には送りません）。</p>}
      {!canSend && (
        <p className="text-sm text-[#7a2e05]">
          Gmail に送信の許可がありません。<a href="/settings/gmail">設定 → Gmail</a> で「Gmail につなぎ直す」を押し、送信も許可してください。下書きは保存できます。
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
