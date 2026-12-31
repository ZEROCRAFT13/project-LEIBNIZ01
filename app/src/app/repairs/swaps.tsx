"use client";

import { useState, useTransition } from "react";
import { yen } from "@/lib/format";
import { label, slotLabel } from "@/lib/labels";
import type { RepairPart, RepairSwap } from "@/lib/repair-parts";
import { swapAction, undoSwapAction, type RepairFormState } from "./actions";

const input = "min-h-10 rounded-md border border-[#cfcfc8] bg-white px-2 text-sm";
const EMPTY = { unitPartId: "", code: "", reason: "", disposal: "" };
const FAILED = { ok: false, message: "送れませんでした。通信を確かめて、もう一度お試しください。" };

/** 交換した部品の記録。修理中だけ、足す・取り消すができる */
export function Swaps({ id, parts, swaps, repairing }: { id: number; parts: RepairPart[]; swaps: RepairSwap[]; repairing: boolean }) {
  const [v, setV] = useState(EMPTY);
  const [m, setM] = useState<RepairFormState>(null);
  const [pending, start] = useTransition();
  const set = (o: Partial<typeof EMPTY>) => setV((x) => ({ ...x, ...o }));
  if (swaps.length === 0 && !repairing) return null;
  const total = swaps.reduce((a, s) => a + s.cost, 0);
  return (
    <section aria-label="交換した部品" className="flex flex-col gap-3 rounded-md border border-stone-300 px-4 py-3 text-sm">
      <h3 className="font-bold">交換した部品</h3>
      {swaps.length === 0 ? (
        <p className="text-stone-600">まだありません。</p>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {swaps.map((s) => (
              <li key={s.installedId}>
                <span className="font-medium">{label(slotLabel, s.slot)}</span>：{s.removed} → {s.installed}　{yen(s.cost)}
                <span className="block text-stone-600">
                  {s.reason}・外した部品は{s.removedStatus === "in_rma" ? "メーカー保証に出す" : "廃棄"}
                </span>
                {repairing && s.undoable && (
                  <button type="button" disabled={pending} onClick={() => start(async () => setM(await undoSwapAction(id, s.installedId).catch(() => FAILED)))} className="text-blue-800 underline disabled:opacity-60">
                    取り消して元の部品に戻す
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p>付けた部品の原価（税抜）の合計：{yen(total)}</p>
        </>
      )}
      {repairing && (
        <details>
          <summary className="cursor-pointer text-blue-800 underline">部品を交換した</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              start(async () => {
                const r = await swapAction(id, v).catch(() => FAILED);
                setM(r);
                if (r?.ok) setV(EMPTY);
              });
            }}
            className="mt-3 flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1">
              <span className="font-medium">外した部品</span>
              <select value={v.unitPartId} onChange={(e) => set({ unitPartId: e.target.value })} required className={`${input} w-full`}>
                <option value="">選んでください</option>
                {parts.map((p) => (
                  <option key={p.unitPartId} value={p.unitPartId}>
                    {label(slotLabel, p.slot)}：{p.name}
                    {p.serialNo && `（${p.serialNo}）`}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">外した部品をどうするか</span>
              <select value={v.disposal} onChange={(e) => set({ disposal: e.target.value })} required className={`${input} w-full max-w-80`}>
                <option value="">選んでください</option>
                <option value="in_rma">メーカー保証に出す（RMA中）</option>
                <option value="scrapped">廃棄</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">付けた部品のバーコード（シリアル）</span>
              <input value={v.code} onChange={(e) => set({ code: e.target.value })} required maxLength={200} autoComplete="off" className={`${input} w-full max-w-md font-mono`} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">交換した理由</span>
              <input value={v.reason} onChange={(e) => set({ reason: e.target.value })} required maxLength={200} placeholder="例：電源が入らない" className={`${input} w-full`} />
            </label>
            <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center self-start rounded-md border border-[#cfcfc8] bg-white px-4 font-medium disabled:opacity-60">
              交換を記録する
            </button>
          </form>
        </details>
      )}
      {m && (
        <p role={m.ok ? "status" : "alert"} className={m.ok ? "text-green-900" : "text-[#8a1c12]"}>
          {m.message}
        </p>
      )}
    </section>
  );
}
