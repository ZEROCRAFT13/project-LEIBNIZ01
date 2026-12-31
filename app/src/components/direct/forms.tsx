"use client";

import { useActionState, useState } from "react";
import { approveMailTextAction, confirmAction, createDirectAction, emailAction, noticeAction, resendAction, resolveNoticeAction, updateDirectAction } from "@/app/direct/actions";
import type { FbmState } from "@/app/fbm/actions";
import { buttonClass, inputClass, Message } from "@/components/fbm/forms";

type Sku = { id: number; code: string; name: string };
export type OrderValues = { orderNo: string; orderedAt: string; shipBy: string; skuId: string; qty: string; totalAmount: string; note: string };

/** 直販の注文を登録する。orderId があれば、確定前の注文を直す */
export function DirectOrderForm({ skus, initial, orderId }: { skus: Sku[]; initial: OrderValues; orderId?: number }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(orderId ? updateDirectAction : createDirectAction, null);
  const [v, setV] = useState({ ...initial, email: "" });
  const field = (k: keyof typeof v) => ({
    name: k,
    value: v[k],
    onChange: (e: { target: { value: string } }) => {
      const val = e.target.value;
      setV((x) => ({ ...x, [k]: val }));
    },
  });
  return (
    <form action={action} className="flex flex-col gap-3">
      {orderId && <input type="hidden" name="orderId" value={orderId} />}
      <div className="flex flex-wrap gap-3">
        <label className="flex min-w-52 flex-1 flex-col gap-1 text-sm font-medium">
          注文番号
          <input {...field("orderNo")} autoComplete="off" placeholder="LX-1001" className={`${inputClass} font-mono`} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          注文日時
          <input type="datetime-local" {...field("orderedAt")} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          発送予定日（任意・お客様に見せる）
          <input type="date" {...field("shipBy")} className={inputClass} />
        </label>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="flex min-w-52 flex-1 flex-col gap-1 text-sm font-medium">
          機種
          <select {...field("skuId")} className={inputClass}>
            <option value="">選んでください</option>
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code}（{s.name}）
              </option>
            ))}
          </select>
        </label>
        <label className="flex w-24 flex-col gap-1 text-sm font-medium">
          数
          <input {...field("qty")} inputMode="numeric" className={`${inputClass} font-mono`} />
        </label>
        <label className="flex w-44 flex-col gap-1 text-sm font-medium">
          注文の合計（税込・円）
          <input {...field("totalAmount")} inputMode="numeric" className={`${inputClass} font-mono`} />
        </label>
      </div>
      {!orderId && (
        <label className="flex flex-col gap-1 text-sm font-medium">
          お客様のメールアドレス
          <input {...field("email")} type="email" autoComplete="off" className={inputClass} />
          <span className="text-xs font-normal text-stone-500">暗号化して、個人情報の区画にだけ保存します。あとからでも入れられます。</span>
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm font-medium">
        社内のメモ（任意）
        <input {...field("note")} maxLength={500} className={inputClass} />
        <span className="text-xs font-normal text-stone-500">お客様の名前・住所・電話番号・メールアドレスは書かないでください。</span>
      </label>
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit`}>
        {orderId ? "内容を直す" : "注文を登録する"}
      </button>
      <Message state={state} />
    </form>
  );
}

export function EmailForm({ orderId, email }: { orderId: number; email: string | null }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(emailAction, null);
  const [v, setV] = useState(email ?? "");
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-60 flex-1 flex-col gap-1 text-sm font-medium">
          メールアドレス
          <input name="email" type="email" autoComplete="off" value={v} onChange={(e) => setV(e.target.value)} className={inputClass} />
        </label>
        <button type="submit" disabled={pending || v === (email ?? "")} className={buttonClass}>
          保存
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function ConfirmButton({ orderId, mail }: { orderId: number; mail: boolean }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(confirmAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <button type="submit" disabled={pending} className="h-12 w-full rounded-md bg-blue-800 text-lg font-bold text-white disabled:opacity-50">
        {mail ? "注文を確定する（お客様に注文確定メールを送る）" : "注文を確定する"}
      </button>
      <Message state={state} />
    </form>
  );
}

export function ResendButton({ orderId, kind, label }: { orderId: number; kind: string; label: string }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(resendAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="kind" value={kind} />
      <button type="submit" disabled={pending} className="h-10 w-fit rounded-md border border-blue-800 px-4 text-sm font-bold text-blue-800 disabled:opacity-60">
        {pending ? "送っています…" : label}
      </button>
      <Message state={state} />
    </form>
  );
}

/** 問題が発生したときのお知らせ。direct はお客様に出す。Amazon の自社出荷は社内の記録だけ */
export function NoticeForm({ orderId, direct }: { orderId: number; direct: boolean }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(noticeAction, null);
  const [body, setBody] = useState("");
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="direct" value={direct ? "1" : "0"} />
      <label className="flex flex-col gap-1 text-sm font-medium">
        {direct ? "お客様に出す文" : "社内の記録"}
        <textarea name="body" value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={1000} className="rounded-md border border-stone-400 bg-white px-3 py-2 font-normal" />
        <span className="text-xs font-normal text-stone-500">お客様の名前・住所・電話番号・メールアドレスは書かないでください。</span>
      </label>
      {direct && (
        <label className="flex w-52 flex-col gap-1 text-sm font-medium">
          新しい発送予定日（変わるとき）
          <input type="date" name="shipBy" className={inputClass} />
        </label>
      )}
      <button type="submit" disabled={pending || body.trim() === ""} className={`${buttonClass} w-fit`}>
        {direct ? "承認して、お客様に出す" : "記録する"}
      </button>
      <Message state={state} />
    </form>
  );
}

export function ResolveNoticeButton({ orderId }: { orderId: number }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(resolveNoticeAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit`}>
        解決した
      </button>
      <Message state={state} />
    </form>
  );
}

export function ApproveMailTextButton({ version }: { version: number }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(approveMailTextAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="version" value={version} />
      <button type="submit" disabled={pending} className={`${buttonClass} w-fit`}>
        この文面で、お客様に送れるようにする
      </button>
      <Message state={state} />
    </form>
  );
}
