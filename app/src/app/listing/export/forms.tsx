"use client";

import { startTransition, useActionState, useState } from "react";
import { confirmPriceColumnAction, runExportAction, saveColumnRuleAction, undoExportAction, uploadTemplateAction, type SimpleState } from "../actions";

function Msg({ s }: { s: SimpleState }) {
  if (!s) return null;
  return (
    <span role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {s.message}
    </span>
  );
}
const btn = "inline-flex min-h-9 items-center rounded-md border px-3.5 text-sm font-medium disabled:opacity-60";

export function TemplateUpload() {
  const [s, act, pending] = useActionState(uploadTemplateAction, null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const f = e.currentTarget.querySelector<HTMLInputElement>("input[type=file]")?.files?.[0];
        if (!f) return;
        const fd = new FormData();
        fd.set("file", f);
        startTransition(() => act(fd));
      }}
      className="flex flex-wrap items-center gap-3"
    >
      <input type="file" accept=".xlsx,.xlsm" aria-label="在庫ファイルのテンプレート" className="text-sm" />
      <button type="submit" disabled={pending} className={`${btn} border-blue-800 bg-blue-800 text-white`}>
        {pending ? "読み込んでいます…" : "テンプレートを読み込む"}
      </button>
      <Msg s={s} />
    </form>
  );
}

export function ConfirmPriceButton({ done }: { done: boolean }) {
  const [s, act, pending] = useActionState(confirmPriceColumnAction, null);
  return (
    <span className="flex items-center gap-2">
      <button type="button" disabled={pending || done} onClick={() => startTransition(() => act())} className={`${btn} border-[#cfcfc8] bg-white`}>
        {done ? "確かめ済み" : "この列で合っている（確かめた）"}
      </button>
      <Msg s={s} />
    </span>
  );
}

const KINDS: [string, string][] = [
  ["core", "必須"],
  ["title", "タイトル"],
  ["price", "価格"],
  ["offer", "在庫"],
  ["variation", "バリエーション"],
  ["image", "画像"],
  ["desc", "説明文"],
  ["attr", "属性"],
];

export function RuleRow({ field, tpl, kind, scope }: { field: string; tpl: string; kind: string; scope: string }) {
  const [s, act, pending] = useActionState(saveColumnRuleAction, null);
  const [v, setV] = useState({ tpl, kind, scope });
  const send = (del: boolean) => {
    const fd = new FormData();
    fd.set("field", field);
    fd.set("tpl", v.tpl);
    fd.set("kind", v.kind);
    fd.set("scope", v.scope);
    if (del) fd.set("delete", "1");
    startTransition(() => act(fd));
  };
  const changed = v.tpl !== tpl || v.kind !== kind || v.scope !== scope;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })} aria-label="種類" className="rounded border border-[#cfcfc8] bg-white px-1 py-0.5 text-xs">
        {KINDS.map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
      <select value={v.scope} onChange={(e) => setV({ ...v, scope: e.target.value })} aria-label="対象" className="rounded border border-[#cfcfc8] bg-white px-1 py-0.5 text-xs">
        <option value="both">親と子</option>
        <option value="child">子だけ</option>
        <option value="parent">親だけ</option>
      </select>
      <input value={v.tpl} onChange={(e) => setV({ ...v, tpl: e.target.value })} aria-label="書き込む値" className="min-w-48 flex-1 rounded border border-[#cfcfc8] bg-white px-1.5 py-0.5 font-mono text-xs" />
      <button type="button" disabled={pending || !changed} onClick={() => send(false)} className="rounded border border-[#cfcfc8] bg-white px-2 py-0.5 text-xs disabled:opacity-50">
        保存
      </button>
      <button type="button" disabled={pending} onClick={() => send(true)} className="text-xs text-[#8a1c12]">
        消す
      </button>
      {s && !s.ok && <Msg s={s} />}
    </span>
  );
}

export function RunExport({ preset, series, changed, del, sig, priced, ready }: { preset: string; series: string; changed: boolean; del: boolean; sig: string; priced: number; ready: boolean }) {
  const [s, act, pending] = useActionState(runExportAction, null);
  const [seen, setSeen] = useState(false);
  const [markLive, setMarkLive] = useState(true);
  return (
    <div className="flex flex-col gap-3">
      {priced > 0 && (
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} />
          売価 {priced} 件を目で確かめた
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={markLive} onChange={(e) => setMarkLive(e.target.checked)} />
        書き出した新規の SKU を「登録済み」にする（Amazon で通らなかったら、下の記録で取り消せます）
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={pending || !ready || (priced > 0 && !seen)}
          onClick={() => {
            const fd = new FormData();
            fd.set("preset", preset);
            fd.set("series", series);
            if (changed) fd.set("changed", "1");
            if (del) fd.set("del", "1");
            if (markLive) fd.set("markLive", "1");
            if (seen) fd.set("seen", sig);
            startTransition(() => act(fd));
          }}
          className={`${btn} border-blue-800 bg-blue-800 text-white`}
        >
          {pending ? "作っています…" : "Excel を作る"}
        </button>
        <span className="text-xs text-stone-600">作ったファイルを読み直して、SKU と売価がこの画面の値と同じか照合してから渡します。</span>
      </div>
      {s && (
        <div role={s.ok ? "status" : "alert"} className={`rounded-md px-4 py-3 text-sm ${s.ok ? "bg-[#dff0e3] text-[#1b5129]" : "bg-[#fbe1de] text-[#8a1c12]"}`}>
          {s.message}
          {s.ok && s.id && (
            <a href={`/listing/exports/${s.id}`} className="ml-2 font-medium underline">
              ダウンロード
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export function UndoButton({ id }: { id: number }) {
  const [s, act, pending] = useActionState(undoExportAction, null);
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (!window.confirm("Amazon で登録が通らなかったとき用です。この書き出しで「登録済み」にした SKU を未登録に戻します（ASIN のある構成はそのまま）。よろしいですか？")) return;
          const fd = new FormData();
          fd.set("exportId", String(id));
          startTransition(() => act(fd));
        }}
        className="text-xs text-blue-800 underline"
      >
        登録を取り消す
      </button>
      <Msg s={s} />
    </span>
  );
}
