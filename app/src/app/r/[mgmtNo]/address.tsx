"use client";

import { useState } from "react";
import type { ReturnAddress } from "@/lib/pii/customer-address-calc";
import { input, plain, primary } from "./style";

const FIELDS = [
  { name: "name", label: "お名前", autoComplete: "name", inputMode: "text" },
  { name: "postalCode", label: "郵便番号", autoComplete: "postal-code", inputMode: "numeric" },
  { name: "address", label: "ご住所（建物名・部屋番号まで）", autoComplete: "street-address", inputMode: "text" },
  { name: "phone", label: "お電話番号", autoComplete: "tel", inputMode: "tel" },
] as const;

/** 修理した製品の返送先 */
export function AddressForm({ saved, pending, onSave }: { saved: ReturnAddress | null; pending: boolean; onSave: (a: ReturnAddress) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState<ReturnAddress>(saved ?? { name: "", postalCode: "", address: "", phone: "" });
  if (saved && !editing) {
    return (
      <section aria-label="返送先" className="rounded-md border border-stone-300 px-4 py-3">
        <h3 className="text-sm font-bold">返送先</h3>
        <p className="break-words">
          〒{saved.postalCode} {saved.address}
          <br />
          {saved.name} 様　{saved.phone}
        </p>
        <button type="button" onClick={() => setEditing(true)} className={plain}>
          返送先を変える
        </button>
      </section>
    );
  }
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onSave(v)) setEditing(false);
      }}
      className="flex flex-col gap-3 rounded-md border border-stone-300 px-4 py-3"
    >
      <h3 className="font-bold">返送先を教えてください</h3>
      <p className="text-sm leading-6 text-stone-600">修理した製品をお返しするためだけに使います。</p>
      {FIELDS.map((f) => (
        <label key={f.name} className="flex flex-col gap-1">
          <span className="text-sm font-bold">{f.label}</span>
          <input value={v[f.name]} onChange={(e) => setV((o) => ({ ...o, [f.name]: e.target.value }))} required maxLength={300} autoComplete={f.autoComplete} inputMode={f.inputMode} className={input} />
        </label>
      ))}
      <button type="submit" disabled={pending} className={primary}>
        返送先を送る
      </button>
    </form>
  );
}
