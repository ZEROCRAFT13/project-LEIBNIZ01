"use client";

import { useActionState, useState } from "react";
import { closeLineAction, type ReceiveState } from "@/app/purchases/actions";
import { closeReasonLabel, label } from "@/lib/labels";

const inputClass = "h-11 rounded-md border border-stone-400 bg-white px-3";

// 届かなかった分（欠品・キャンセル）を、明細ごとに数を入れて閉じる。0 にすると戻す（仕様書 F3）
export function CloseLine({
  purchaseId,
  lineId,
  qty,
  received,
  closedQty,
  closedReason,
}: {
  purchaseId: number;
  lineId: number;
  qty: number;
  received: number;
  closedQty: number;
  closedReason: string | null;
}) {
  const [state, action, pending] = useActionState<ReceiveState, FormData>(closeLineAction, null);
  const [open, setOpen] = useState(false);
  const max = qty - received;

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        {closedQty > 0 && (
          <span className="font-medium text-amber-900">
            届かない分 {closedQty}個（{label(closeReasonLabel, closedReason ?? "")}）
          </span>
        )}
        {max > 0 && !open && (
          <button type="button" onClick={() => setOpen(true)} className="text-stone-700 underline">
            {closedQty > 0 ? "届かない分を直す" : "届かない分（欠品・キャンセル）を閉じる"}
          </button>
        )}
      </div>
      {open && (
        <form action={action} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="purchaseId" value={purchaseId} />
          <input type="hidden" name="lineId" value={lineId} />
          <label className="flex flex-col gap-1 font-medium">
            届かない数（0で戻す）
            <input
              name="closedQty"
              type="number"
              min={0}
              max={max}
              defaultValue={closedQty > 0 ? closedQty : max}
              className={`${inputClass} w-28`}
            />
          </label>
          <label className="flex flex-col gap-1 font-medium">
            理由
            <select name="reason" defaultValue={closedReason ?? "shortage"} className={inputClass}>
              <option value="shortage">欠品</option>
              <option value="cancelled">キャンセル</option>
            </select>
          </label>
          <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
            閉じる
          </button>
          <button type="button" onClick={() => setOpen(false)} className="h-11 px-2 text-stone-700 underline">
            やめる
          </button>
        </form>
      )}
      {state && (
        <p
          role={state.ok ? "status" : "alert"}
          className={`rounded-md px-4 py-2 ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}
        >
          {state.message}
        </p>
      )}
    </div>
  );
}
