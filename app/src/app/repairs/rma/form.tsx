"use client";

import { useState, useTransition } from "react";
import { resolveAction, sendAction, type RmaState } from "./actions";

const input = "min-h-10 w-full rounded-md border border-[#cfcfc8] bg-white px-2 text-sm";
const button = "inline-flex min-h-10 items-center self-start rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60";
const FAILED = { ok: false, message: "送れませんでした。通信を確かめて、もう一度お試しください。" };

const Note = ({ m }: { m: RmaState }) =>
  m && (
    <p role={m.ok ? "status" : "alert"} className={`text-sm ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {m.message}
    </p>
  );

export function SendForm({ itemId, sent, suppliers, initial }: { itemId: number; sent: boolean; suppliers: { id: number; name: string }[]; initial: { supplierId: string; rmaNo: string; reason: string } }) {
  const [v, setV] = useState(initial);
  const [m, setM] = useState<RmaState>(null);
  const [pending, start] = useTransition();
  const set = (o: Partial<typeof initial>) => setV((x) => ({ ...x, ...o }));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => setM(await sendAction(itemId, v).catch(() => FAILED)));
      }}
      className="flex max-w-xl flex-col gap-3 text-sm"
    >
      <label className="flex flex-col gap-1">
        <span className="font-medium">送り先</span>
        <select value={v.supplierId} onChange={(e) => set({ supplierId: e.target.value })} required className={input}>
          <option value="">選んでください</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">受付番号（まだなければ空）</span>
        <input value={v.rmaNo} onChange={(e) => set({ rmaNo: e.target.value })} maxLength={60} autoComplete="off" className={`${input} font-mono`} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">故障の様子</span>
        <input value={v.reason} onChange={(e) => set({ reason: e.target.value })} required maxLength={300} className={input} />
      </label>
      <button type="submit" disabled={pending} className={button}>
        {sent ? "記録を直す" : "送ったことを記録する"}
      </button>
      <Note m={m} />
    </form>
  );
}

export function ResolveForm({ caseId }: { caseId: number }) {
  const [result, setResult] = useState("replaced");
  const [v, setV] = useState({ serial: "", amount: "", note: "" });
  const [m, setM] = useState<RmaState>(null);
  const [pending, start] = useTransition();
  const set = (o: Partial<typeof v>) => setV((x) => ({ ...x, ...o }));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => setM(await resolveAction(caseId, result, v).catch(() => FAILED)));
      }}
      className="flex max-w-xl flex-col gap-3 text-sm"
    >
      <label className="flex flex-col gap-1">
        <span className="font-medium">結果</span>
        <select value={result} onChange={(e) => setResult(e.target.value)} className={input}>
          <option value="replaced">交換品が届いた・直って戻った</option>
          <option value="refunded">返金された</option>
          <option value="rejected">断られた（部品は廃棄にする）</option>
        </select>
      </label>
      {result === "replaced" && (
        <label className="flex flex-col gap-1">
          <span className="font-medium">届いた部品のシリアル</span>
          <input value={v.serial} onChange={(e) => set({ serial: e.target.value })} maxLength={100} autoComplete="off" className={`${input} font-mono`} />
        </label>
      )}
      {result === "refunded" && (
        <label className="flex flex-col gap-1">
          <span className="font-medium">返金の金額（円）</span>
          <input value={v.amount} onChange={(e) => set({ amount: e.target.value })} required inputMode="numeric" className={input} />
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span className="font-medium">{result === "rejected" ? "断られた理由" : "メモ（なければ空）"}</span>
        <input value={v.note} onChange={(e) => set({ note: e.target.value })} required={result === "rejected"} maxLength={500} className={input} />
      </label>
      <button type="submit" disabled={pending} className={button}>
        結果を記録する
      </button>
      <Note m={m} />
    </form>
  );
}
