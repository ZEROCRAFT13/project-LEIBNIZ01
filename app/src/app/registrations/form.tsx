"use client";

import { useState, useTransition } from "react";
import { decideAction, type DecisionState } from "./actions";

const input = "min-h-10 rounded-md border border-[#cfcfc8] bg-white px-2 text-sm";
const button = "inline-flex min-h-10 items-center rounded-md border px-4 text-sm font-medium disabled:opacity-60";

/** 申し込み1つを認めるか断る。needsShipping：発送日がまだ分からない（注文番号か発送日を入れてもらう） */
export function DecisionForm({ id, orderNo, needsShipping }: { id: number; orderNo: string | null; needsShipping: boolean }) {
  const [order, setOrder] = useState(orderNo ?? "");
  const [shipDate, setShipDate] = useState("");
  const [note, setNote] = useState("");
  const [m, setM] = useState<DecisionState>(null);
  const [pending, start] = useTransition();
  const decide = (approve: boolean) => start(async () => setM(await decideAction(id, { approve, note, orderNo: order, shipDate })));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        decide(true);
      }}
      className="flex flex-col gap-3"
    >
      {needsShipping && (
        <div className="flex flex-wrap gap-4">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Amazon の注文番号</span>
            <input value={order} onChange={(e) => setOrder(e.target.value)} maxLength={40} placeholder="000-0000000-0000000" className={`${input} w-56 font-mono`} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">または、確かめた発送日</span>
            <input type="date" value={shipDate} onChange={(e) => setShipDate(e.target.value)} className={input} />
          </label>
        </div>
      )}
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">確かめたこと（お客様には見えません）</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} required maxLength={500} placeholder="例：本体のシールと納品書の写真で確認" className={`${input} w-full`} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={pending} className={`${button} border-blue-800 bg-blue-800 text-white`}>
          認める
        </button>
        <button type="button" disabled={pending} onClick={() => decide(false)} className={`${button} border-[#cfcfc8] bg-white`}>
          断る
        </button>
      </div>
      {m && !m.ok && (
        <p role="alert" className="text-sm text-[#8a1c12]">
          {m.message}
        </p>
      )}
    </form>
  );
}
