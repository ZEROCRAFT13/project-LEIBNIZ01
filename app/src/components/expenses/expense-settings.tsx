"use client";

import { useActionState } from "react";
import { expenseCategoryAction, expenseRuleAction, type ExpenseSettingState } from "@/app/settings/expenses/actions";

function Message({ state }: { state: ExpenseSettingState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** 区分の一覧（名前を変える・使う／使わない）と、区分を足す */
export function CategoryList({ categories }: { categories: { id: number; name: string; active: boolean; taxable: boolean; lines: number }[] }) {
  const [state, action, pending] = useActionState<ExpenseSettingState, FormData>(expenseCategoryAction, null);
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-stone-100">
        {categories.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
            {/* key に名前を入れて、変えたあとの名前を入力欄に出す */}
            <form key={c.name} action={action} className="flex items-center gap-2">
              <input type="hidden" name="op" value="rename" />
              <input type="hidden" name="id" value={c.id} />
              <input
                name="name"
                defaultValue={c.name}
                maxLength={30}
                aria-label={`${c.name}の名前`}
                className={`h-10 w-56 rounded-md border border-stone-400 px-3 ${c.active ? "" : "text-stone-400"}`}
              />
              <button type="submit" disabled={pending} className="text-sm text-blue-800 underline">
                名前を変える
              </button>
            </form>
            <span className="text-sm text-stone-600">{c.lines}件</span>
            <form action={action}>
              <input type="hidden" name="op" value="taxable" />
              <input type="hidden" name="id" value={c.id} />
              <input type="hidden" name="taxable" value={c.taxable ? "0" : "1"} />
              <button type="submit" disabled={pending} className="text-sm text-stone-700 underline" title="押すと切り替わります">
                {c.taxable ? "消費税を含む" : "消費税を含まない"}
              </button>
            </form>
            <form action={action}>
              <input type="hidden" name="op" value="active" />
              <input type="hidden" name="id" value={c.id} />
              <input type="hidden" name="active" value={c.active ? "0" : "1"} />
              <button type="submit" disabled={pending} className="text-sm text-stone-700 underline">
                {c.active ? "使わないようにする" : "使う"}
              </button>
            </form>
          </li>
        ))}
      </ul>
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="op" value="add" />
        <label className="flex flex-col gap-1 text-sm font-medium">
          区分を足す
          <input name="name" maxLength={30} required className="h-11 w-56 rounded-md border border-stone-400 px-3" />
        </label>
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          足す
        </button>
      </form>
      <Message state={state} />
    </div>
  );
}

/** ルールの一覧（消す）と、ルールを足す */
export function RuleList({
  rules,
  categories,
}: {
  rules: { id: number; pattern: string; categoryName: string }[];
  categories: { id: number; name: string }[];
}) {
  const [state, action, pending] = useActionState<ExpenseSettingState, FormData>(expenseRuleAction, null);
  return (
    <div className="flex flex-col gap-3">
      {rules.length === 0 ? (
        <p className="text-sm text-stone-600">まだルールはありません。明細を開いて区分を付けるときにも作れます。</p>
      ) : (
        <ul className="flex flex-col divide-y divide-stone-100">
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
              <span className="font-mono">{r.pattern}</span>
              <span>→ {r.categoryName}</span>
              <form action={action} className="ml-auto">
                <input type="hidden" name="op" value="remove" />
                <input type="hidden" name="id" value={r.id} />
                <button type="submit" disabled={pending} className="text-red-800 underline">
                  消す
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <form action={action} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="op" value="add" />
        <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
          摘要に含まれる名前（例：GOOGLE*W）
          <input name="pattern" maxLength={100} required autoComplete="off" className="h-11 rounded-md border border-stone-400 px-3 font-mono" />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          区分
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
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          足す
        </button>
      </form>
      <Message state={state} />
    </div>
  );
}
