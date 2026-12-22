"use client";

import { useActionState, useState } from "react";
import { fixPurchaseAction, keepPurchaseAction, type ReceiveState } from "@/app/purchases/actions";
import { yen as yenPlus } from "@/lib/format";
import { perUnitAlloc } from "@/lib/purchase-calc";
import type { FixHistory, FixView } from "@/lib/purchase-fix";
import { EXTRA_KINDS, extraKindLabel, parseFixInput, planFix, type ExtraKind, type PlannedLine } from "@/lib/purchase-fix-calc";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";
const subButton = "h-11 rounded-md border border-stone-400 px-4";
const mainButton = "h-11 rounded-md bg-blue-800 px-5 font-bold text-white disabled:opacity-60";

const dateTime = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" });
const yen = (n: number) => (n < 0 ? `−${yenPlus(-n)}` : yenPlus(n));

type Row = { key: number; id: number | null; kind: ExtraKind; description: string; amount: string };

/** 部品1個の原価（税抜の本体 ＋ 振り分け）。余りの1円で幅が出ることがある */
function unitCost(l: PlannedLine): string {
  const u = perUnitAlloc(l.alloc, Math.max(l.qty - l.closedQty, 1));
  const excl = l.unitPrice - l.unitTax;
  return u.low === u.high ? yen(excl + u.low) : `${yen(excl + u.low)}〜${yen(excl + u.high)}`;
}

// 国内の仕入れの「明細と合計を直す」（docs/purchase-fix-design.md）。部品以外の行と消費税だけを直す。
// 見込みはその場で計算して見せるが、保存のときにサーバーで計算し直す
export function FixPanel({ purchaseId, view, open }: { purchaseId: number; view: FixView; open: boolean }) {
  const [state, action, pending] = useActionState<ReceiveState, FormData>(fixPurchaseAction, null);
  // 開いた時刻より後に保存できたら、フォームを閉じる
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const editing = openedAt !== null && !(state?.ok && state.at > openedAt);
  const [rows, setRows] = useState<Row[]>([]);
  const [tax, setTax] = useState("");
  const [reason, setReason] = useState("");
  const { current: cur, mailTotal } = view;

  const start = () => {
    setRows(
      cur.lines
        .filter((l) => !l.part)
        .map((l) => {
          const kind = l.kind ?? "shipping";
          const amount = l.qty * l.unitPrice;
          return { key: l.id, id: l.id, kind, description: l.description, amount: String(kind === "adjustment" ? amount : Math.abs(amount)) };
        }),
    );
    setTax("");
    setReason("");
    setOpenedAt(Date.now());
  };
  const add = (kind: ExtraKind) => setRows((rs) => [...rs, { key: -1 - Math.max(0, ...rs.map((r) => -r.key)), id: null, kind, description: extraKindLabel[kind], amount: "" }]);
  // 内容が種類の名前のままなら、種類と一緒に変える
  const setKind = (r: Row, kind: ExtraKind) => update(r.key, { kind, ...(r.description === extraKindLabel[r.kind] ? { description: extraKindLabel[kind] } : {}) });
  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const extras = rows.map(({ id, kind, description, amount }) => ({ id, kind, description, amount }));
  const parsed = parseFixInput({ extras, tax, reason: reason || "（まだ）" });
  const planned = parsed.ok ? planFix(cur, parsed.value) : parsed;
  const plan = planned.ok ? planned.plan : null;
  const shownState = !editing || (state && state.at > openedAt) ? state : null;

  return (
    <div className="flex flex-col gap-4 px-5 py-4 text-sm">
      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        <Amount label="登録した合計" value={yen(cur.total)} />
        {mailTotal !== null && <Amount label="メールの合計" value={yen(mailTotal)} />}
        {mailTotal !== null && mailTotal !== cur.total && (
          <span className={view.unchecked ? "font-bold text-red-800" : "text-stone-600"}>
            登録が {yen(Math.abs(cur.total - mailTotal))} {cur.total > mailTotal ? "多い" : "少ない"}
          </span>
        )}
        {cur.matched > 0 && <Amount label="照合した引き落とし" value={yen(cur.matched)} />}
      </dl>

      {view.sent && <p className="rounded-md bg-stone-100 px-3 py-2 text-stone-800">freee に送った記録があるので、ここでは直せません。金額は freee で直してください。</p>}

      {open && !view.sent && !editing && (
        <button type="button" onClick={start} className={`${mainButton} self-start`}>
          明細と合計を直す
        </button>
      )}
      {open && view.unchecked && !editing && <KeepForm purchaseId={purchaseId} />}

      {open && editing && (
        <form action={action} className="flex flex-col gap-4 rounded-md border border-stone-300 p-4">
          <input type="hidden" name="purchaseId" value={purchaseId} />
          <input type="hidden" name="lastId" value={view.lastId} />
          <input type="hidden" name="extras" value={JSON.stringify(extras)} />
          <p className="text-stone-700">引き落としの額と同じになるように、部品以外の行を直してください。部品の単価は変わらず、差額は部品の原価に金額の割合で分かれます。</p>
          <ul className="flex flex-col gap-1">
            {cur.lines
              .filter((l) => l.part)
              .map((l) => (
                <li key={l.id} className="flex flex-wrap justify-between gap-x-4 text-stone-700">
                  <span>{l.description}</span>
                  <span className="font-mono">
                    {yen(l.unitPrice)} × {l.qty} = {yen(l.qty * l.unitPrice)}
                  </span>
                </li>
              ))}
          </ul>
          {rows.map((r) => (
            <div key={r.key} className="flex flex-wrap items-end gap-2 border-t border-stone-200 pt-3">
              <label className="flex flex-col gap-1 font-medium">
                種類
                <select value={r.kind} onChange={(e) => setKind(r, e.target.value as ExtraKind)} className={input}>
                  {EXTRA_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {extraKindLabel[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-40 flex-1 flex-col gap-1 font-medium">
                内容
                <input value={r.description} maxLength={100} onChange={(e) => update(r.key, { description: e.target.value })} className={input} />
              </label>
              <label className="flex flex-col gap-1 font-medium">
                {r.kind === "discount" || r.kind === "points" ? "引く額（税込）" : r.kind === "adjustment" ? "額（税込。引くなら −）" : "額（税込）"}
                <input value={r.amount} inputMode={r.kind === "adjustment" ? "text" : "numeric"} onChange={(e) => update(r.key, { amount: e.target.value })} className={`${input} w-40 text-right font-mono`} />
              </label>
              <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} className="h-11 px-2 text-red-800 underline">
                消す
              </button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {EXTRA_KINDS.map((k) => (
              <button key={k} type="button" onClick={() => add(k)} className={subButton}>
                ＋ {extraKindLabel[k]}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1 font-medium">
            うち消費税（空なら合計から計算。領収書に書いてあれば、その額）
            <input name="tax" value={tax} inputMode="numeric" onChange={(e) => setTax(e.target.value)} placeholder={plan ? String(plan.tax) : ""} className={`${input} w-40 text-right font-mono`} />
          </label>

          <div aria-live="polite" className="flex flex-col gap-1 rounded-md bg-blue-50 px-4 py-3 text-blue-950">
            {plan ? (
              <>
                <p className="text-base font-bold">
                  合計 {yen(cur.total)} → {yen(plan.total)}（うち消費税 {yen(cur.tax)} → {yen(plan.tax)}）
                </p>
                {mailTotal !== null && <p>{plan.total === mailTotal ? "メールの合計と同じになります。" : `メールの合計（${yen(mailTotal)}）とは ${yen(Math.abs(plan.total - mailTotal))} ちがいます。`}</p>}
                {cur.matched > 0 && <p>{plan.total === cur.matched ? "照合した引き落としと同じになり、支払い済みになります。" : `照合した引き落とし（${yen(cur.matched)}）との差は ${yen(plan.total - cur.matched)} です。`}</p>}
                {plan.lines
                  .filter((l) => l.part)
                  .map((l) => (
                    <p key={l.id}>
                      {l.description}の原価（1個・税抜） {unitCost(cur.lines.find((x) => x.id === l.id)!)} → {unitCost(l)}
                    </p>
                  ))}
              </>
            ) : (
              <p>{planned.ok ? "" : planned.message}</p>
            )}
          </div>
          {view.frozen.internal + view.frozen.sold > 0 && (
            <p className="rounded-md bg-amber-100 px-3 py-2 text-amber-950">
              この仕入れの部品のうち、{[view.frozen.internal > 0 && `自社用に払い出した${view.frozen.internal}個の経費`, view.frozen.sold > 0 && `販売を確定した${view.frozen.sold}個の値段`].filter(Boolean).join("と、")}は、前の原価のまま変わりません。
            </p>
          )}
          <label className="flex flex-col gap-1 font-medium">
            理由（前後の値と一緒に、記録に残ります）
            <input name="reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例：クーポンの値引きがメールの明細になかった" className={input} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending || !plan || reason.trim() === ""} className={mainButton}>
              {pending ? "保存中…" : "直す"}
            </button>
            <button type="button" onClick={() => setOpenedAt(null)} className={subButton}>
              やめる
            </button>
          </div>
        </form>
      )}

      {shownState && (
        <p role={shownState.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 ${shownState.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
          {shownState.message}
        </p>
      )}

      {view.history.length > 0 && <History rows={view.history} />}
    </div>
  );
}

function Amount({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="inline text-stone-500">{label} </dt>
      <dd className="inline font-mono">{value}</dd>
    </div>
  );
}

/** 合計がメールとちがうが、直さなくてよいとき。理由を残して一覧から外す（記録すると、この欄は消えて下の記録に出る） */
function KeepForm({ purchaseId }: { purchaseId: number }) {
  const [state, action, pending] = useActionState<ReceiveState, FormData>(keepPurchaseAction, null);
  const [reason, setReason] = useState("");
  return (
    <details>
      <summary className="cursor-pointer text-blue-800 underline">直さなくてよいとき（このままでよい）</summary>
      <form action={action} className="mt-2 flex flex-col gap-3 rounded-md border border-stone-300 p-4">
        <input type="hidden" name="purchaseId" value={purchaseId} />
        <p>金額は変えず、「メールと合計がちがう仕入れ」の一覧から外します。</p>
        <label className="flex flex-col gap-1 font-medium">
          理由（記録に残ります）
          <input name="reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例：引き落としは登録した合計と同じだった" className={input} />
        </label>
        <button type="submit" disabled={pending || reason.trim() === ""} className={`${subButton} self-start font-bold disabled:opacity-60`}>
          {pending ? "保存中…" : "このままでよいと記録する"}
        </button>
        {state && !state.ok && (
          <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-red-900">
            {state.message}
          </p>
        )}
      </form>
    </details>
  );
}

/** 種類と内容がちがうときは両方（例：ポイント「d払い」） */
const extraName = (l: PlannedLine) => (l.kind && l.description !== extraKindLabel[l.kind] ? `${extraKindLabel[l.kind]}「${l.description}」` : l.description);
const extrasText = (lines: PlannedLine[]) =>
  lines
    .filter((l) => !l.part)
    .map((l) => `${extraName(l)} ${yen(l.qty * l.unitPrice)}`)
    .join("、") || "なし";

/** 直した記録（新しい順）。前の値も残っている */
function History({ rows }: { rows: FixHistory[] }) {
  return (
    <section aria-label="直した記録" className="flex flex-col gap-2 border-t border-stone-200 pt-3">
      <h3 className="font-bold">直した記録</h3>
      <ul className="flex flex-col gap-3">
        {rows.map((h) => (
          <li key={h.id} className="flex flex-col gap-0.5">
            <span className="text-stone-600">
              {dateTime.format(h.at)} {h.by}
            </span>
            <span>
              {h.kind === "keep" ? "このままでよい" : `合計 ${yen(h.before.total)} → ${yen(h.after.total)}（うち消費税 ${yen(h.before.tax)} → ${yen(h.after.tax)}）`}
            </span>
            {h.kind === "fix" && (
              <span className="text-stone-600">
                部品以外の行：{extrasText(h.before.lines)} → {extrasText(h.after.lines)}
              </span>
            )}
            <span>理由：{h.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
