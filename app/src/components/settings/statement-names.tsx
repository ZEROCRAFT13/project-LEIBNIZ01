"use client";

import { useActionState } from "react";
import { statementNameAction, type MasterState } from "@/app/settings/masters-actions";

// 仕入先ごとの「明細に出る名前」。カード・口座の明細の摘要にこの名前が含まれていたら、その仕入先の支払いとして照合する
export function StatementNames({ supplierId, names }: { supplierId: number; names: { id: number; pattern: string }[] }) {
  const [state, action, pending] = useActionState<MasterState, FormData>(statementNameAction, null);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-stone-700">
        カードや口座の明細の摘要に出る名前を入れます（例：<span className="font-mono">ﾄﾞｽﾊﾟﾗ</span>、
        <span className="font-mono">AMAZON.CO.JP</span>）。全角・半角、大文字・小文字、空白の違いは気にしなくて大丈夫です。銀行の出金は、仕入先の名前・デビット・経費のルールのどれかに合うものだけを ZERO-BIT に入れます。
      </p>
      {names.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {names.map((n) => (
            <li key={n.id} className="flex items-center gap-2 rounded-md border border-stone-300 px-3 py-1">
              <span className="font-mono">{n.pattern}</span>
              <form action={action}>
                <input type="hidden" name="id" value={supplierId} />
                <input type="hidden" name="op" value="remove" />
                <input type="hidden" name="nameId" value={n.id} />
                <button type="submit" disabled={pending} className="text-xs text-red-800 underline">
                  消す
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="id" value={supplierId} />
        <input type="hidden" name="op" value="add" />
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
          明細に出る名前
          <input name="pattern" autoComplete="off" className="h-11 rounded-md border border-stone-400 bg-white px-3 font-mono" />
        </label>
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          足す
        </button>
      </form>
      {state && (
        <p
          role={state.ok ? "status" : "alert"}
          className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}
        >
          {state.messages.join(" ")}
        </p>
      )}
    </div>
  );
}
