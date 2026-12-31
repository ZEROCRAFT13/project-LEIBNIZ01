"use client";

import { useState, useTransition } from "react";
import { carrierLabel, repairCoverageLabel } from "@/lib/labels";
import type { RepairStep } from "@/lib/repair-calc";
import { createAction, stepAction, type RepairFormState } from "./actions";

const input = "min-h-10 rounded-md border border-[#cfcfc8] bg-white px-2 text-sm";
const button = "inline-flex min-h-10 items-center rounded-md border px-4 text-sm font-medium disabled:opacity-60";
const FAILED = { ok: false, message: "送れませんでした。通信を確かめて、もう一度お試しください。" };

type Field = { name: string; label: string; kind: "text" | "area" | "select"; value?: string; options?: [string, string][]; hint?: string };
/** notify：お客様のページの表示が変わるので、メールで知らせるかを選べる */
type StepDef = { button: string; notify?: true; fields: Field[] };

export type StepDefaults = { instructions: string; estimate: string; staff: { id: number; name: string }[]; me: number; repairedBy: number | null };

function stepDef(step: RepairStep, d: StepDefaults): StepDef {
  const staff = (except: number | null): [string, string][] => d.staff.filter((s) => s.id !== except).map((s) => [String(s.id), s.name]);
  const free: [string, string][] = ["warranty", "goodwill"].map((c) => [c, repairCoverageLabel[c]]);
  switch (step) {
    case "accept":
      return {
        button: "受付を認める",
        notify: true,
        fields: [
          { name: "coverage", label: "無償か有償かの見込み", kind: "select", options: [...free, ["paid", repairCoverageLabel.paid]] },
          { name: "instructions", label: "送り先と送り方の案内（お客様に見えます）", kind: "area", value: d.instructions },
        ],
      };
    case "arrive":
      return { button: "到着を記録する", notify: true, fields: [{ name: "code", label: "届いた本体の管理番号", kind: "text", hint: "シールの QR を読むか、番号を入れる" }] };
    case "estimate":
      return {
        button: "見積をお客様に出す",
        notify: true,
        fields: [
          { name: "amount", label: "金額（税込・円）", kind: "text" },
          { name: "detail", label: "修理の内容・送料・振込先（お客様に見えます）", kind: "area", value: d.estimate },
        ],
      };
    case "agree":
    case "decline":
      return { button: step === "agree" ? "同意をもらった" : "断られた", fields: [{ name: "note", label: "何で返事を確かめたか（ページ以外で返事をもらったとき）", kind: "text", hint: "例：12/31 のメール" }] };
    case "payment":
      return { button: "入金を確かめた", notify: true, fields: [] };
    case "start":
      return { button: "修理を始める", notify: true, fields: [] };
    case "waitParts":
      return { button: "部品待ちにする", notify: true, fields: [] };
    case "finish":
      return {
        button: "修理が終わった",
        fields: [
          { name: "repairedBy", label: "修理した人", kind: "select", options: staff(null), value: String(d.me) },
          { name: "result", label: "直した内容（お客様に見えます）", kind: "area" },
        ],
      };
    case "rework":
      return { button: "修理に戻す", fields: [] };
    case "ship":
      return {
        button: "返送した",
        notify: true,
        fields: [
          { name: "inspectedBy", label: "検品した人（修理した人とは別の人）", kind: "select", options: staff(d.repairedBy) },
          { name: "carrier", label: "運送会社", kind: "select", options: Object.entries(carrierLabel) },
          { name: "trackingNo", label: "送り状番号", kind: "text" },
        ],
      };
    case "cancel":
      return { button: "修理を取り消す", notify: true, fields: [{ name: "note", label: "取り消す理由（お客様には見えません）", kind: "text" }] };
  }
}

const REASON: Field = { name: "coverage", label: "無償で直す理由", kind: "select", options: ["warranty", "goodwill"].map((c) => [c, repairCoverageLabel[c]]) };

/** 1つの修理を、次に進める操作。いちばん多い操作だけを開き、ほかはたたんでおく */
export function Steps({ id, version, steps, diagnosing, canNotify, defaults }: { id: number; version: string; steps: RepairStep[]; diagnosing: boolean; canNotify: boolean; defaults: StepDefaults }) {
  const [m, setM] = useState<RepairFormState>(null); // 状態が進んで入力欄が替わっても、結果は残す
  const def = (s: RepairStep): StepDef => {
    const d = stepDef(s, defaults);
    return s === "start" && diagnosing ? { ...d, button: "無償で修理を始める", fields: [REASON] } : d;
  };
  return (
    <div className="flex flex-col gap-4">
      {steps.map((s, i) =>
        i === 0 ? (
          <StepForm key={`${version}-${s}`} onResult={setM} id={id} step={s} def={def(s)} canNotify={canNotify} main />
        ) : (
          <details key={`${version}-${s}`}>
            <summary className="cursor-pointer text-sm text-blue-800 underline">{def(s).button}</summary>
            <div className="mt-3">
              <StepForm onResult={setM} id={id} step={s} def={def(s)} canNotify={canNotify} />
            </div>
          </details>
        ),
      )}
      {m && (
        <p role={m.ok ? "status" : "alert"} className={`text-sm ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {m.message}
        </p>
      )}
    </div>
  );
}

function StepForm({ onResult, id, step, def, canNotify, main = false }: { onResult: (r: RepairFormState) => void; id: number; step: RepairStep; def: StepDef; canNotify: boolean; main?: boolean }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(def.fields.map((f) => [f.name, f.value ?? ""])));
  const [notify, setNotify] = useState(true);
  const [pending, start] = useTransition();
  const set = (name: string, v: string) => setValues((o) => ({ ...o, [name]: v }));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => onResult(await stepAction(id, step, canNotify && def.notify === true && notify, values).catch(() => FAILED)));
      }}
      className="flex flex-col gap-3"
    >
      {def.fields.map((f) => (
        <label key={f.name} className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{f.label}</span>
          {f.kind === "area" ? (
            <textarea value={values[f.name]} onChange={(e) => set(f.name, e.target.value)} required rows={6} maxLength={2000} className={`${input} w-full py-2 leading-6`} />
          ) : f.kind === "select" ? (
            <select value={values[f.name]} onChange={(e) => set(f.name, e.target.value)} required className={`${input} w-full max-w-80`}>
              <option value="">選んでください</option>
              {f.options!.map(([v, text]) => (
                <option key={v} value={v}>
                  {text}
                </option>
              ))}
            </select>
          ) : (
            <input value={values[f.name]} onChange={(e) => set(f.name, e.target.value)} required maxLength={500} placeholder={f.hint} autoComplete="off" className={`${input} w-full max-w-md`} />
          )}
        </label>
      ))}
      {def.notify && canNotify && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="size-4" />
          お客様にメールで知らせる（定型文）
        </label>
      )}
      <button type="submit" disabled={pending} className={`${button} self-start ${main ? "border-blue-800 bg-blue-800 text-white" : "border-[#cfcfc8] bg-white"}`}>
        {def.button}
      </button>
    </form>
  );
}

/** メールや Amazon のメッセージで受けた修理を、人が登録する */
export function CreateForm() {
  const [code, setCode] = useState("");
  const [symptom, setSymptom] = useState("");
  const [m, setM] = useState<RepairFormState>(null);
  const [pending, start] = useTransition();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createAction(code, symptom).catch(() => FAILED);
          setM(r);
          if (r?.ok) {
            setCode("");
            setSymptom("");
          }
        });
      }}
      className="flex flex-col gap-3"
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">管理番号か製品シリアル</span>
        <input value={code} onChange={(e) => setCode(e.target.value)} required maxLength={200} autoComplete="off" className={`${input} w-full max-w-md font-mono`} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">症状（お客様の名前や連絡先は書かない）</span>
        <input value={symptom} onChange={(e) => setSymptom(e.target.value)} required maxLength={200} placeholder="例：電源が入らない" className={`${input} w-full`} />
      </label>
      <button type="submit" disabled={pending} className={`${button} self-start border-blue-800 bg-blue-800 text-white`}>
        登録する
      </button>
      {m && (
        <p role={m.ok ? "status" : "alert"} className={`text-sm ${m.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {m.message}
        </p>
      )}
    </form>
  );
}
