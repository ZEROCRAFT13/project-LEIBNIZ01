"use client";

import { useActionState } from "react";
import { saveCompanyAction, type CompanyState } from "@/app/settings/company/actions";
import type { CompanyProfile } from "@/lib/company-calc";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";

/** 自社の情報を入れる（納品書・請求書に載る） */
export function CompanyForm({ profile }: { profile: CompanyProfile | null }) {
  const [state, action, pending] = useActionState<CompanyState, FormData>(saveCompanyAction, null);
  const field = (name: keyof CompanyProfile, label: string, hint?: string, props: Record<string, unknown> = {}) => (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      <input name={name} defaultValue={profile?.[name] == null ? "" : String(profile[name])} className={input} {...props} />
      {hint && <span className="text-xs font-normal text-stone-600">{hint}</span>}
    </label>
  );
  return (
    <form action={action} className="flex flex-col gap-4">
      {field("name", "会社（屋号）の名前", undefined, { required: true, maxLength: 100 })}
      {field("representative", "代表者（肩書と氏名）", "お客様が見る「個人情報の取り扱いについて」に、運営会社として載せるときだけ入れます（Zero-Craft では載せません）。例：代表取締役 ○○ ○○", { maxLength: 100 })}
      <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
        {field("postalCode", "郵便番号", "例：100-0001", { inputMode: "numeric" })}
        {field("address", "住所", undefined, { maxLength: 200 })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {field("phone", "電話番号", "例：03-1234-5678", { inputMode: "tel" })}
        {field("email", "メールアドレス", undefined, { type: "email" })}
      </div>
      {field("invoiceRegNo", "インボイスの登録番号", "T と13桁の数字。登録していなければ空のまま（請求書に載りません）")}
      {field("bankAccount", "振込先", "例：○○銀行 ○○支店 普通 1234567 カ）ゼロビット（請求書に載ります）", { maxLength: 200 })}
      {field("paymentTermsDays", "支払期限（請求日から何日）", "請求書の「お支払期限」になります", { inputMode: "numeric", className: `${input} w-28` })}
      {state && (
        <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
          {state.message}
        </p>
      )}
      <button type="submit" disabled={pending} className="h-11 self-start rounded-md bg-stone-800 px-5 font-bold text-white disabled:opacity-60">
        保存する
      </button>
    </form>
  );
}
