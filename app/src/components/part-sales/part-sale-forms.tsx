"use client";

import { useActionState, type ReactNode } from "react";
import { createPartSaleAction, partSaleAction, type PartSaleState } from "@/app/finance/part-sales/actions";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";
const primary = "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60";
const plain = "h-11 rounded-md border border-stone-400 px-4 text-stone-800 disabled:opacity-60";

function Message({ state }: { state: PartSaleState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** 新しい販売（下書き）を作る */
export function NewPartSaleForm({ partners, today }: { partners: { id: number; name: string }[]; today: string }) {
  const [state, action, pending] = useActionState<PartSaleState, FormData>(createPartSaleAction, null);
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          取引先
          <select name="partnerId" required defaultValue="" className={input}>
            <option value="" disabled>
              選ぶ
            </option>
            {partners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          日付
          <input type="date" name="soldOn" required max={today} defaultValue={today} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          振込手数料（円）
          <input name="fee" inputMode="numeric" autoComplete="off" className={`${input} w-32 text-right font-mono`} />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium">
          メモ
          <input name="memo" maxLength={200} autoComplete="off" className={input} />
        </label>
        <button type="submit" disabled={pending} className={primary}>
          下書きを作る
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 1つのボタンの操作（確定・取り消し・外す・捨てるなど） */
export function SaleButton({
  saleId,
  op,
  extra,
  tone = "primary",
  children,
}: {
  saleId: number;
  op: string;
  extra?: Record<string, string | number>;
  tone?: "primary" | "plain" | "link";
  children: ReactNode;
}) {
  const [state, action, pending] = useActionState<PartSaleState, FormData>(partSaleAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="op" value={op} />
      {Object.entries(extra ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <button type="submit" disabled={pending} className={tone === "link" ? "text-sm text-red-800 underline" : tone === "plain" ? plain : primary}>
        {children}
      </button>
      {state && !state.ok && <p className="text-sm text-red-900">{state.message}</p>}
      {state && state.ok && tone !== "link" && <p className="text-sm text-green-900">{state.message}</p>}
    </form>
  );
}

/** バーコードで部品を入れる（読んだら欄を空にして、続けて読めるようにする） */
export function ScanForm({ saleId }: { saleId: number }) {
  const [state, action, pending] = useActionState<PartSaleState, FormData>(partSaleAction, null);
  return (
    <form key={state?.at ?? 0} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="op" value="scan" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium">
          部品のバーコード（シリアル、シリアルのない部品は JAN）
          <input name="code" autoFocus autoComplete="off" className={`${input} font-mono`} />
        </label>
        <button type="submit" disabled={pending} className={primary}>
          入れる
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** シリアルのない部品を型番と数で入れる */
export function ModelQtyForm({ saleId, models }: { saleId: number; models: { id: number; name: string; modelNo: string; stock: number }[] }) {
  const [state, action, pending] = useActionState<PartSaleState, FormData>(partSaleAction, null);
  if (models.length === 0) return null;
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="op" value="model" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          シリアルのない部品
          <select name="partModelId" required defaultValue="" className={input}>
            <option value="" disabled>
              選ぶ
            </option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}（{m.modelNo}・在庫 {m.stock}）
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          数
          <input name="qty" inputMode="numeric" required className={`${input} w-24 text-right font-mono`} />
        </label>
        <button type="submit" disabled={pending} className={plain}>
          入れる
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 下書きの振込手数料・メモ */
export function DraftHeaderForm({ saleId, fee, memo }: { saleId: number; fee: number; memo: string }) {
  const [state, action, pending] = useActionState<PartSaleState, FormData>(partSaleAction, null);
  return (
    <form key={`${fee}-${memo}`} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="op" value="update" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          振込手数料（円）
          <input name="fee" defaultValue={fee} inputMode="numeric" className={`${input} w-32 text-right font-mono`} />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium">
          メモ
          <input name="memo" defaultValue={memo} maxLength={200} className={input} />
        </label>
        <button type="submit" disabled={pending} className={plain}>
          変える
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 入金日を入れる */
export function PaidForm({ saleId, today }: { saleId: number; today: string }) {
  const [state, action, pending] = useActionState<PartSaleState, FormData>(partSaleAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="saleId" value={saleId} />
      <input type="hidden" name="op" value="paid" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          入金日
          <input type="date" name="paidOn" required max={today} defaultValue={today} className={input} />
        </label>
        <button type="submit" disabled={pending} className={primary}>
          入金を確認した
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}
