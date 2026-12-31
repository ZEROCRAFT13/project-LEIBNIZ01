"use client";

import { useActionState, useState } from "react";
import { confirmAction, createDirectAction, emailAction, updateDirectAction } from "@/app/direct/actions";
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
          出荷期限（任意）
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

export function ConfirmButton({ orderId }: { orderId: number }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(confirmAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <button type="submit" disabled={pending} className="h-12 w-full rounded-md bg-blue-800 text-lg font-bold text-white disabled:opacity-50">
        注文を確定する
      </button>
      <Message state={state} />
    </form>
  );
}
