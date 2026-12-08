"use client";

import { useActionState, useState } from "react";
import {
  addPrepaymentAction,
  createImportAction,
  importCostAction,
  type CreateImportState,
  type ImportState,
} from "@/app/imports/actions";
import { COST_KINDS, costKindLabel } from "@/lib/import-calc";

const inputClass = "h-11 rounded-md border border-stone-400 bg-white px-3";
const buttonClass = "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60";

function Message({ state }: { state: ImportState }) {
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

/** 代行業者への前払い（振り込んだ）を記録する */
export function PrepaymentForm({ agents, today }: { agents: { id: number; name: string }[]; today: string }) {
  const [state, action, pending] = useActionState<ImportState, FormData>(addPrepaymentAction, null);
  if (agents.length === 0) {
    return <p className="text-sm text-stone-600">輸入代行の仕入先がありません。設定 → 仕入先で、種類を「輸入代行」にして登録してください。</p>;
  }
  return (
    <form action={action} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          代行業者
          <select name="supplierId" className={inputClass} defaultValue={agents[0].id}>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          振り込んだ日
          <input name="paidOn" type="date" defaultValue={today} max={today} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          額（円）
          <input name="amount" inputMode="numeric" className={`${inputClass} w-40 font-mono`} />
        </label>
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm font-medium">
          メモ（任意）
          <input name="note" maxLength={200} className={inputClass} />
        </label>
        <button type="submit" disabled={pending} className={buttonClass}>
          前払いを記録
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

type Model = { id: number; name: string; modelNo: string };

/** 買い付けの登録：代行業者・注文番号・日付・商品（型番・数・円の単価） */
export function ImportForm({ agents, models, today }: { agents: { id: number; name: string }[]; models: Model[]; today: string }) {
  const [state, action, pending] = useActionState<CreateImportState, FormData>(createImportAction, null);
  const [lines, setLines] = useState([{ partModelId: "", qty: "1", unitPrice: "" }]);
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          代行業者
          <select name="supplierId" className={inputClass} defaultValue={agents[0]?.id}>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          注文番号（あれば）
          <input name="orderNo" maxLength={60} className={`${inputClass} font-mono`} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          買い付けの日
          <input name="orderedOn" type="date" defaultValue={today} max={today} className={inputClass} />
        </label>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">商品（円の単価。諸費用は登録したあとに、請求が来るたびに足します）</p>
        {lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <select
              aria-label={`${i + 1}行目の部品`}
              value={l.partModelId}
              onChange={(e) => set(i, { partModelId: e.target.value })}
              className={`${inputClass} min-w-64 flex-1`}
            >
              <option value="">部品を選ぶ</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}（{m.modelNo}）
                </option>
              ))}
            </select>
            <input
              aria-label={`${i + 1}行目の数`}
              value={l.qty}
              inputMode="numeric"
              onChange={(e) => set(i, { qty: e.target.value })}
              className={`${inputClass} w-24 font-mono`}
            />
            <input
              aria-label={`${i + 1}行目の単価（円）`}
              placeholder="単価（円）"
              value={l.unitPrice}
              inputMode="numeric"
              onChange={(e) => set(i, { unitPrice: e.target.value })}
              className={`${inputClass} w-36 font-mono`}
            />
            {lines.length > 1 && (
              <button type="button" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} className="h-11 px-2 text-sm text-red-800 underline">
                消す
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => setLines((ls) => [...ls, { partModelId: "", qty: "1", unitPrice: "" }])}
          className="self-start text-sm text-blue-800 underline"
        >
          ＋ 商品の行を足す
        </button>
      </div>
      <button type="submit" disabled={pending} className={`${buttonClass} self-start`}>
        買い付けを登録
      </button>
      {state && state.errors.length > 0 && (
        <ul role="alert" className="rounded-md bg-red-100 px-4 py-2 text-sm text-red-900">
          {state.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** 諸費用を足す */
export function AddCostForm({ purchaseId }: { purchaseId: number }) {
  const [state, action, pending] = useActionState<ImportState, FormData>(importCostAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="purchaseId" value={purchaseId} />
      <input type="hidden" name="op" value="add" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          種類
          <select name="kind" className={inputClass} defaultValue="intl_shipping">
            {COST_KINDS.map((k) => (
              <option key={k} value={k}>
                {costKindLabel[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          額（円）
          <input name="amount" inputMode="numeric" className={`${inputClass} w-36 font-mono`} />
        </label>
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm font-medium">
          メモ（請求書の番号など）
          <input name="note" maxLength={60} className={inputClass} />
        </label>
        <button type="submit" disabled={pending} className={buttonClass}>
          足す
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 1つのボタンの操作（諸費用を消す・原価を確定） */
export function CostButton({
  purchaseId,
  op,
  lineId,
  children,
  confirmText,
}: {
  purchaseId: number;
  op: "remove" | "confirm";
  lineId?: number;
  children: React.ReactNode;
  confirmText?: string;
}) {
  const [state, action, pending] = useActionState<ImportState, FormData>(importCostAction, null);
  const [sure, setSure] = useState(!confirmText);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="purchaseId" value={purchaseId} />
      <input type="hidden" name="op" value={op} />
      {lineId !== undefined && <input type="hidden" name="lineId" value={lineId} />}
      {confirmText && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-1 h-5 w-5" />
          {confirmText}
        </label>
      )}
      <button
        type="submit"
        disabled={pending || !sure}
        className={op === "confirm" ? `${buttonClass} self-start` : "self-start text-xs text-red-800 underline disabled:opacity-60"}
      >
        {children}
      </button>
      <Message state={state} />
    </form>
  );
}

/** 書類の品目ごとの関税 */
export function DutyForm({ purchaseId, lineId, duty }: { purchaseId: number; lineId: number; duty: number | null }) {
  const [state, action, pending] = useActionState<ImportState, FormData>(importCostAction, null);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="purchaseId" value={purchaseId} />
      <input type="hidden" name="op" value="duty" />
      <input type="hidden" name="lineId" value={lineId} />
      <input
        name="duty"
        aria-label="書類の関税（円）"
        defaultValue={duty ?? ""}
        placeholder="—"
        inputMode="numeric"
        className="h-9 w-28 rounded-md border border-stone-400 px-2 text-right font-mono"
      />
      <button type="submit" disabled={pending} className="text-xs text-blue-800 underline">
        保存
      </button>
      {state && !state.ok && <span className="text-xs text-red-900">{state.message}</span>}
    </form>
  );
}
