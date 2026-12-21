"use client";

import { startTransition, useActionState, useState } from "react";
import { applyLedgerSkusAction, importLedgerAction, savePartModelsAction } from "./actions";

/**
 * 台帳のバックアップを選んで取り込む。
 * 台帳に読み込んだ写真（settings.media）は取り込まないので、送る前に画面で外す（ファイルが小さくなる）
 */
export function ImportLedgerForm({ hasData, needConfirm = false }: { hasData: boolean; needConfirm?: boolean }) {
  const [s, act, pending] = useActionState(importLedgerAction, null);
  const [file, setFile] = useState<File | null>(null);
  const [overwrite, setOverwrite] = useState(false);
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
    if (overwrite) fd.set("overwrite", "yes");
    startTransition(() => act(fd));
  };
  return (
    <div className="flex flex-col gap-3">
      {needConfirm && (
        <label className="flex items-start gap-2 rounded-md border border-[#c0392b] bg-[#fbe1de] px-3 py-2 text-sm text-[#8a1c12]">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} className="mt-1" />
          <span>
            最後の取り込みのあと、アプリで台帳を直しています。取り込み直すと、その分が消えます。<b>アプリで直した分を消して上書きする</b>
          </span>
        </label>
      )}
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
          disabled={!file || pending || (needConfirm && !overwrite)}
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

/** 機種と構成表をそろえる（ボタンは件数が0でも同じ場所に置く。結果のメッセージを消さないため） */
export function ApplySkusButton({ count }: { count: number }) {
  const [s, act, pending] = useActionState(applyLedgerSkusAction, null);
  return (
    <div className="flex flex-col items-end gap-1.5">
      <button
        type="button"
        disabled={pending || count === 0}
        onClick={() => {
          if (window.confirm(`${count} 件の機種を作る・つなぐ・構成表を直します。機種の構成表は組立の照合に使われます。よろしいですか？`)) startTransition(() => act());
        }}
        className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-60"
      >
        {pending ? "そろえています…" : `機種と構成表をそろえる（${count}件）`}
      </button>
      {s && (
        <div role={s.ok ? "status" : "alert"} className={`max-w-xl text-right text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
          {s.message}
          {s.failed && s.failed.length > 0 && <span className="block text-xs">{s.failed.slice(0, 5).join("／")}</span>}
        </div>
      )}
    </div>
  );
}

/** 出品用の部品にひもづける型番を選ぶ */
export function PartModelsForm({
  partId,
  candidates,
}: {
  partId: number;
  candidates: { id: number; maker: string; modelNo: string; name: string; linked: boolean; suggested: boolean }[];
}) {
  const [s, act, pending] = useActionState(savePartModelsAction, null);
  const [picked, setPicked] = useState(() => new Set(candidates.filter((c) => c.linked).map((c) => c.id)));
  const toggle = (id: number) =>
    setPicked((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const suggested = candidates.filter((c) => c.suggested && !picked.has(c.id));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("partId", String(partId));
        for (const id of picked) fd.append("model", String(id));
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-3"
    >
      {candidates.length === 0 ? (
        <p className="text-sm text-stone-600">この種類の型番が部品マスタにありません。先に「設定 → 部品の型番」で登録してください。</p>
      ) : (
        <>
          {suggested.length > 0 && (
            <button
              type="button"
              onClick={() => setPicked((cur) => new Set([...cur, ...suggested.map((c) => c.id)]))}
              className="self-start rounded-md border border-[#cfcfc8] bg-white px-3 py-1.5 text-sm"
            >
              候補 {suggested.length} 件をまとめて選ぶ
            </button>
          )}
          <ul className="flex max-h-[28rem] flex-col overflow-y-auto rounded-md border border-stone-200">
            {candidates.map((c) => (
              <li key={c.id} className="border-b border-stone-100 last:border-0">
                <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-stone-50">
                  <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} className="h-4 w-4" />
                  <span className="min-w-0 flex-1">
                    {c.maker} <span className="font-mono text-xs">{c.modelNo}</span>
                    <span className="block text-xs text-stone-600">{c.name}</span>
                  </span>
                  {c.suggested && <span className="rounded bg-blue-100 px-2 py-0.5 text-xs text-blue-950">候補</span>}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-60">
          {pending ? "保存しています…" : `${picked.size} 件をひもづける`}
        </button>
        {s && (
          <span role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
            {s.message}
          </span>
        )}
      </div>
    </form>
  );
}
