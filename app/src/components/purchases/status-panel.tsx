"use client";

import { useActionState } from "react";
import { markArrivedAction, paymentAction, type ReceiveState } from "@/app/purchases/actions";
import { ymd } from "@/lib/format";
import { label, paidSourceLabel } from "@/lib/labels";

const inputClass = "h-11 rounded-md border border-stone-400 bg-white px-3";
const buttonClass = "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60";

// 仕入れの2つの軸のうち、人が付ける部分：追跡番号のない荷物の到着と、振込・代引きの支払い（仕様書 F3）
export function StatusPanel({
  purchaseId,
  status,
  arrivedManually,
  hasDelivered,
  paidOn,
  paidSource,
}: {
  purchaseId: number;
  status: string;
  arrivedManually: boolean;
  hasDelivered: boolean;
  paidOn: string | null;
  paidSource: string | null;
}) {
  const [arriveState, arrive, arriving] = useActionState<ReceiveState, FormData>(markArrivedAction, null);
  const [payState, pay, paying] = useActionState<ReceiveState, FormData>(paymentAction, null);
  const latest = [arriveState, payState]
    .filter((s): s is NonNullable<ReceiveState> => s != null)
    .sort((a, b) => b.at - a.at)[0];
  const canArrive = (status === "ordered" || status === "in_transit") && !hasDelivered;

  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-14 text-sm font-medium text-stone-600">モノ</span>
        {canArrive && (
          <form action={arrive}>
            <input type="hidden" name="purchaseId" value={purchaseId} />
            <input type="hidden" name="arrived" value="1" />
            <button type="submit" disabled={arriving} className={buttonClass}>
              届いた（到着済みにする）
            </button>
          </form>
        )}
        {canArrive && <span className="text-sm text-stone-600">追跡番号があれば、仕入れの一覧で送り状を読むと自動で付きます。</span>}
        {arrivedManually && status === "arrived" && (
          <form action={arrive}>
            <input type="hidden" name="purchaseId" value={purchaseId} />
            <input type="hidden" name="arrived" value="0" />
            <button type="submit" disabled={arriving} className="text-sm text-red-800 underline">
              到着の記録を取り消す
            </button>
          </form>
        )}
        {!canArrive && !(arrivedManually && status === "arrived") && (
          <span className="text-sm text-stone-600">箱のシリアルを読むと、在庫反映の状態が進みます。</span>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <span className="w-14 self-center text-sm font-medium text-stone-600">支払い</span>
        {paidOn ? (
          <>
            <span className="self-center">
              {ymd(paidOn)} に支払い済み（{label(paidSourceLabel, paidSource ?? "")}）
            </span>
            {paidSource !== "statement" && (
              <form action={pay} className="self-center">
                <input type="hidden" name="purchaseId" value={purchaseId} />
                <input type="hidden" name="paid" value="0" />
                <button type="submit" disabled={paying} className="text-sm text-red-800 underline">
                  未払いに戻す
                </button>
              </form>
            )}
          </>
        ) : (
          <form action={pay} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="purchaseId" value={purchaseId} />
            <input type="hidden" name="paid" value="1" />
            <label className="flex flex-col gap-1 text-sm font-medium">
              支払った日（空なら今日）
              <input name="paidOn" type="date" className={inputClass} />
            </label>
            <button type="submit" disabled={paying} className={buttonClass}>
              支払い済みにする
            </button>
          </form>
        )}
      </div>

      {latest && (
        <p
          role={latest.ok ? "status" : "alert"}
          className={`rounded-md px-4 py-2 text-sm ${latest.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}
        >
          {latest.message}
        </p>
      )}
    </div>
  );
}
