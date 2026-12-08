"use client";

import { useActionState, useState } from "react";
import {
  registerAmazonDealAction,
  registerDealAction,
  registerImportDealAction,
  resolveDealAction,
  saveAmazonSettingsAction,
  saveDealSettingsAction,
  saveImportSettingsAction,
  type DealState,
} from "@/app/finance/freee-deals/actions";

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

/** Amazon の入金の勘定科目・税区分・部門・入金先を freee の選択肢から選ぶ */
export function AmazonSettingsForm({
  options,
  current,
}: {
  options: { accountItems: Option[]; taxes: Option[]; sections: Option[]; banks: Option[] };
  current: Record<string, number | null>;
}) {
  const [state, action, pending] = useActionState<DealState, FormData>(saveAmazonSettingsAction, null);
  const select = (name: string, label: string, list: Option[], hint: string, optional = false) => (
    <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
      {label}
      <select name={name} defaultValue={current[name] ?? (optional ? "0" : "")} className={inputClass} required={!optional}>
        <option value={optional ? "0" : ""}>{optional ? "選ばない（未決済で登録）" : "選ぶ"}</option>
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
        {select("salesAccount", "売上の勘定科目", options.accountItems, "例：売上高（割引・返金もこの科目のマイナス）")}
        {select("salesTax", "売上の税区分", options.taxes, "例：課税売上10%")}
      </div>
      <div className="flex flex-wrap gap-3">
        {select("feeAccount", "手数料の勘定科目", options.accountItems, "例：支払手数料（Amazon 手数料・FBA 手数料）")}
        {select("adsAccount", "広告費の勘定科目", options.accountItems, "例：広告宣伝費")}
        {select("feeTax", "手数料・広告費の税区分", options.taxes, "例：課対仕入10%")}
      </div>
      <div className="flex flex-wrap gap-3">
        {select("sectionSales", "販売の部門", options.sections, "売上・手数料に付ける")}
        {select("sectionMarketing", "マーケティングの部門", options.sections, "広告費に付ける")}
        {select("depositWalletable", "Amazon からの入金先", options.banks, "選ぶと、入金済みのまとまりは入金（決済あり）で登録します", true)}
      </div>
      <button type="submit" disabled={pending} className={`${buttonClass} self-start`}>
        保存
      </button>
      <Message state={state} />
    </form>
  );
}

/** Amazon の入金のまとまりを1つ freee に登録する */
export function RegisterAmazonDealButton({ settlementRowId, settled }: { settlementRowId: number; settled: boolean }) {
  const [state, action, pending] = useActionState<DealState, FormData>(registerAmazonDealAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="settlementRowId" value={settlementRowId} />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "登録しています…" : settled ? "freee に登録（入金済み）" : "freee に登録（未決済）"}
      </button>
      <Message state={state} />
    </form>
  );
}

/** 輸入の勘定科目・税区分と、前払いの口座・振込元の銀行口座を freee の選択肢から選ぶ */
export function ImportSettingsForm({
  options,
  current,
}: {
  options: { accountItems: Option[]; taxes: Option[]; banks: Option[]; wallets: Option[] };
  current: Record<string, number | null>;
}) {
  const [state, action, pending] = useActionState<DealState, FormData>(saveImportSettingsAction, null);
  const select = (name: string, label: string, list: Option[], hint: string) => (
    <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
      {label}
      <select name={name} defaultValue={current[name] ?? ""} className={inputClass} required>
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
        {select("goodsAccount", "商品代・諸費用の勘定科目", options.accountItems, "例：仕入高（関税・送料・手数料も含めます）")}
        {select("goodsTax", "商品代・諸費用の税区分", options.taxes, "税理士と確かめてください")}
      </div>
      <div className="flex flex-wrap gap-3">
        {select("vatAccount", "輸入消費税の勘定科目", options.accountItems, "例：仮払消費税（原価に入れない）")}
        {select("vatTax", "輸入消費税の税区分", options.taxes, "例：輸入仕入（税理士と確かめてください）")}
      </div>
      <div className="flex flex-wrap gap-3">
        {select("prepaidWallet", "前払いの口座", options.wallets, "freee の「その他の決済口座」で作った口座（例：イーウーパスポート前払い）")}
        {select("fromBank", "前払いを振り込む銀行口座", options.banks, "代行業者に振り込む口座")}
      </div>
      <button type="submit" disabled={pending} className={`${buttonClass} self-start`}>
        保存
      </button>
      <Message state={state} />
    </form>
  );
}

/** 前払いか買い付けを1件 freee に登録する */
export function RegisterImportDealButton({ kind, id }: { kind: "prepayment" | "import"; id: number }) {
  const [state, action, pending] = useActionState<DealState, FormData>(registerImportDealAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "登録しています…" : kind === "prepayment" ? "freee に登録（口座振替）" : "freee に登録（前払いから支払い）"}
      </button>
      <Message state={state} />
    </form>
  );
}
