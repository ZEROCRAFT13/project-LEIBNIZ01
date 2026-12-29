"use client";

import { useState, useTransition } from "react";
import { splitExtension } from "@/lib/warranty-calc";
import { saveExtensionAction, saveOpenDateAction, type WarrantyState } from "./actions";

const box = "min-h-10 rounded-md border border-[#cfcfc8] bg-white px-2 text-sm";

/** 延びる長さの1行（標準、またはシリーズ1つ） */
export function ExtensionForm({ seriesId, name, value, placeholder }: { seriesId: number | null; name: string; value: string | null; placeholder?: string }) {
  const init = splitExtension(value);
  const [n, setN] = useState(init ? String(init.n) : "");
  const [unit, setUnit] = useState<string>(init?.unit ?? "days");
  const [m, setM] = useState<WarrantyState>(null);
  const [pending, start] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => setM(await saveExtensionAction(seriesId, n, unit)));
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <span className="min-w-0 flex-[1_1_180px] text-sm font-medium">{name}</span>
      <input value={n} onChange={(e) => setN(e.target.value)} inputMode="numeric" maxLength={6} aria-label={`${name}の延びる長さ`} placeholder={placeholder} className={`${box} w-28`} />
      <select value={unit} onChange={(e) => setUnit(e.target.value)} aria-label={`${name}の単位`} className={box}>
        <option value="days">日</option>
        <option value="months">か月</option>
      </select>
      <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
        保存
      </button>
      {m && (
        <p role={m.ok ? "status" : "alert"} className={`w-full text-sm ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {m.message}
        </p>
      )}
    </form>
  );
}

/** 製品登録の受付を始める日 */
export function OpenDateForm({ value }: { value: string | null }) {
  const [day, setDay] = useState(value ?? "");
  const [m, setM] = useState<WarrantyState>(null);
  const [pending, start] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => setM(await saveOpenDateAction(day)));
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="受付を始める日" className={box} />
      <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
        保存
      </button>
      {m && (
        <p role={m.ok ? "status" : "alert"} className={`w-full text-sm ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {m.message}
        </p>
      )}
    </form>
  );
}
