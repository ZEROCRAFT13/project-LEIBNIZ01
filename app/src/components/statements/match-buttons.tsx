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

/** 経費の区分を付ける。お店の名前でルールも作れる（次からは自動で付く） */
export function ExpenseForm({
  lineId,
  categories,
  suggestedPattern,
}: {
  lineId: number;
  categories: { id: number; name: string }[];
  suggestedPattern: string;
}) {
  const [state, action, pending] = useActionState<StatementState, FormData>(statementMatchAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="lineId" value={lineId} />
      <input type="hidden" name="op" value="expense" />
      <label className="flex flex-col gap-1 text-sm">
        経費の区分
        <select name="categoryId" required defaultValue="" className="h-11 rounded-md border border-stone-400 bg-white px-3">
          <option value="" disabled>
            選ぶ
          </option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="makeRule" value="1" defaultChecked className="h-5 w-5" />
        摘要にこの名前がある明細は、次から自動でこの区分にする
      </label>
      <input
        name="pattern"
        defaultValue={suggestedPattern}
        maxLength={100}
        aria-label="ルールにする名前"
        className="h-11 w-full max-w-sm rounded-md border border-stone-400 px-3 font-mono"
      />
      <p className="text-xs text-stone-500">人の名前はルールにしないでください（振込の相手の名前を残さないため）。</p>
      <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
        経費にする
      </button>
      {state && (
        <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-red-900"}`}>
          {state.message}
        </p>
      )}
    </form>
  );
}
