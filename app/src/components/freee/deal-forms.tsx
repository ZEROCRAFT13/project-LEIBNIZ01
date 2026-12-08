"use client";

import { useActionState, useState } from "react";
import { registerDealAction, resolveDealAction, saveDealSettingsAction, type DealState } from "@/app/finance/freee-deals/actions";

const inputClass = "h-11 rounded-md border border-stone-400 bg-white px-3";
const buttonClass = "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60";

function Message({ state }: { state: DealState }) {
  if (!state) return null;
  return (
    <p
      role={state.ok ? "status" : "alert"}
      className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}
    >
      {state.message}
    </p>
  );
}

type Option = { value: number; label: string };

/** 仕入れの勘定科目・税区分・部門を freee の選択肢から選ぶ */
export function DealSettingsForm({
  options,
  current,
}: {
  options: { accountItems: Option[]; taxes: Option[]; sections: Option[] };
  current: { accountItem: number | null; taxCode: number | null; section: number | null };
}) {
  const [state, action, pending] = useActionState<DealState, FormData>(saveDealSettingsAction, null);
  const select = (name: string, label: string, list: Option[], value: number | null, hint: string) => (
    <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
      {label}
      <select name={name} defaultValue={value ?? ""} className={inputClass} required>
        <option value="">選ぶ</option>
        {list.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <span className="text-xs font-normal text-stone-600">{hint}</span>
    </label>
  );
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        {select("accountItem", "勘定科目", options.accountItems, current.accountItem, "例：仕入高（送料などの諸掛も含めます）")}
        {select("taxCode", "税区分", options.taxes, current.taxCode, "例：課対仕入10%（税理士と確かめてください）")}
        {select("section", "部門", options.sections, current.section, "例：製造")}
      </div>
      <button type="submit" disabled={pending} className={`${buttonClass} self-start`}>
        保存
      </button>
      <Message state={state} />
    </form>
  );
}

/** 1件を freee に登録する（押すまで送らない） */
export function RegisterDealButton({ purchaseId, settled }: { purchaseId: number; settled: boolean }) {
  const [state, action, pending] = useActionState<DealState, FormData>(registerDealAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="purchaseId" value={purchaseId} />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "登録しています…" : settled ? "freee に登録（支払い済み）" : "freee に登録（未決済）"}
      </button>
      <Message state={state} />
    </form>
  );
}

/** 送ったか分からない記録を片づける */
export function ResolveDeal({ rowId }: { rowId: number }) {
  const [state, action, pending] = useActionState<DealState, FormData>(resolveDealAction, null);
  const [found, setFound] = useState(false);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2 text-sm">
      <input type="hidden" name="rowId" value={rowId} />
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={found} onChange={(e) => setFound(e.target.checked)} className="h-5 w-5" />
        freee に取引が有った
      </label>
      {found && <input name="freeeDealId" placeholder="freee の取引の番号" inputMode="numeric" className={`${inputClass} w-44 font-mono`} required />}
      <button type="submit" disabled={pending} className="h-11 rounded-md border border-stone-400 px-4 disabled:opacity-60">
        {found ? "登録済みにする" : "freee に無かった（やり直せるようにする）"}
      </button>
      <Message state={state} />
    </form>
  );
}
