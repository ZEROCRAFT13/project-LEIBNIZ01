"use client";

import { useActionState } from "react";
import { allocateAction, releaseAction, type FbmState } from "@/app/fbm/actions";
import { buttonClass, inputClass, Message } from "@/components/fbm/forms";

/** 注文に1台を引き当てる：これから組む1台を作るか、もうある1台を選ぶ */
export function AllocateForms({ orderId, units }: { orderId: number; units: { mgmtNo: string; label: string }[] }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(allocateAction, null);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <form action={action}>
          <input type="hidden" name="orderId" value={orderId} />
          <button type="submit" disabled={pending} className={buttonClass}>
            新しく組む1台を引き当てる（部品を確保）
          </button>
        </form>
        {units.length > 0 && (
          <form action={action} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="orderId" value={orderId} />
            <label className="flex flex-col gap-1 text-sm font-medium">
              もうある1台から選ぶ
              <select name="mgmtNo" defaultValue={units[0].mgmtNo} className={inputClass}>
                {units.map((u) => (
                  <option key={u.mgmtNo} value={u.mgmtNo}>
                    {u.mgmtNo}（{u.label}）
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={pending} className="h-11 rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60">
              この1台を引き当てる
            </button>
          </form>
        )}
      </div>
      <Message state={state} />
    </div>
  );
}

export function ReleaseButton({ orderId, mgmtNo }: { orderId: number; mgmtNo: string }) {
  const [state, action, pending] = useActionState<FbmState, FormData>(releaseAction, null);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="mgmtNo" value={mgmtNo} />
      <button type="submit" disabled={pending} aria-label={`${mgmtNo} の引き当てを外す`} className="text-sm text-red-800 underline">
        引き当てを外す
      </button>
      {state && !state.ok && <span className="text-sm text-red-800">{state.message}</span>}
    </form>
  );
}
