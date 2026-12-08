"use client";

import { useActionState } from "react";
import { statementMatchAction, type StatementState } from "@/app/finance/statements/actions";

/** 明細の照合の操作（結ぶ・未照合に戻す・対象外にする）。1つのボタン */
export function MatchButton({
  lineId,
  op,
  purchaseId,
  children,
  tone = "primary",
}: {
  lineId: number;
  op: "match" | "unmatch" | "ignore";
  purchaseId?: number;
  children: React.ReactNode;
  tone?: "primary" | "plain";
}) {
  const [state, action, pending] = useActionState<StatementState, FormData>(statementMatchAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="lineId" value={lineId} />
      <input type="hidden" name="op" value={op} />
      {purchaseId !== undefined && <input type="hidden" name="purchaseId" value={purchaseId} />}
      <button
        type="submit"
        disabled={pending}
        className={
          tone === "primary"
            ? "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60"
            : "h-11 rounded-md border border-stone-400 px-4 text-stone-800 disabled:opacity-60"
        }
      >
        {children}
      </button>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-red-900"}`}>
          {state.message}
        </p>
      )}
    </form>
  );
}
