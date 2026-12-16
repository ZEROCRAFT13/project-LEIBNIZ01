"use client";

import { startTransition, useActionState, useState } from "react";
import { importLedgerAction } from "./actions";

/**
 * 台帳のバックアップを選んで取り込む。
 * 台帳に読み込んだ写真（settings.media）は取り込まないので、送る前に画面で外す（ファイルが小さくなる）
 */
export function ImportLedgerForm({ hasData }: { hasData: boolean }) {
  const [s, act, pending] = useActionState(importLedgerAction, null);
  const [file, setFile] = useState<File | null>(null);
  const submit = async () => {
    if (!file) return;
    if (hasData && !window.confirm("今の出品台帳のデータを、このバックアップの内容で上書きします（同じシリーズ・パーツ・構成は置き換え、バックアップにないものは消します）。よろしいですか？")) return;
    let body: Blob = file;
    try {
      const data = JSON.parse(await file.text());
      if (data && data.settings && data.settings.media) {
        delete data.settings.media;
        body = new Blob([JSON.stringify(data)], { type: "application/json" });
      }
    } catch {
      // 読めないファイルはそのまま送り、サーバーの知らせを出す
    }
    const fd = new FormData();
    fd.set("file", body, file.name);
    fd.set("fileName", file.name);
    startTransition(() => act(fd));
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          accept=".json,application/json"
          aria-label="台帳のバックアップ（JSON）"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="text-sm file:mr-3 file:min-h-9 file:rounded-md file:border file:border-[#cfcfc8] file:bg-white file:px-3 file:text-sm"
        />
        <button
          type="button"
          disabled={!file || pending}
          onClick={submit}
          className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {pending ? "取り込んでいます…" : "取り込む"}
        </button>
      </div>
      {s && (
        <div role={s.ok ? "status" : "alert"} className={`flex flex-col gap-1 text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          <span>{s.message}</span>
          {s.notes.length > 0 && (
            <ul className="list-disc pl-5 text-xs leading-5 text-stone-700">
              {s.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
