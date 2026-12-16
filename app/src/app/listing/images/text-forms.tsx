"use client";

import { startTransition, useActionState, useState } from "react";
import { GEN_KINDS, GEN_NAMES, SLOTS } from "@/lib/listing/imagegen-calc";
import type { PartImageInput, SeriesGenInput, SharedGenInput } from "@/lib/listing/imgtext-calc";
import { savePartImageAction, saveSeriesImageGenAction, saveSharedImageGenAction, type SimpleState } from "../actions";

// 商品画像の文言を直す（値が消えないよう onSubmit / startTransition で送る。中身は JSON にして送り、サーバーで確かめる）

function Msg({ s }: { s: SimpleState }) {
  if (!s) return null;
  return (
    <span role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {s.message}
    </span>
  );
}

const box = "w-full rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm";
const mono = "w-full rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 font-mono text-xs leading-5";
const small = "rounded-md border border-[#cfcfc8] bg-white px-2 py-1 text-sm";
const btn = "inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60";
const keyBox = "w-32 shrink-0 rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm";
const valBox = "min-w-0 flex-1 rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 font-mono text-xs leading-5";
const subBox = "w-full rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm sm:w-56 sm:shrink-0";
const sub = "inline-flex min-h-8 items-center rounded-md border border-stone-400 bg-white px-3 text-xs text-stone-800";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-stone-600">
        {label}
        {hint && <span className="ml-2 text-xs text-stone-500">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

const numText = (v: number | "") => (v === "" ? "" : String(v));
const toNum = (t: string): number | "" => (t.trim() === "" ? "" : /^\d+$/.test(t.trim()) ? Number(t.trim()) : (t as unknown as number));

function Save({ pending, s, label = "保存する" }: { pending: boolean; s: SimpleState; label?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="submit" disabled={pending} className={btn}>
        {pending ? "保存しています…" : label}
      </button>
      <Msg s={s} />
    </div>
  );
}

/** シリーズの画像の文言：位置・ヒーロー（見出し・表）・スペック表 */
export function SeriesGenForm({ seriesId, initial, tokens }: { seriesId: number; initial: SeriesGenInput; tokens: string[] }) {
  const [s, act, pending] = useActionState(saveSeriesImageGenAction, null);
  const [v, setV] = useState<SeriesGenInput>(initial);
  const up = (p: Partial<SeriesGenInput>) => setV((cur) => ({ ...cur, ...p }));
  const setHero = (i: number, p: Partial<{ k: string; v: string }>) => up({ heroRows: v.heroRows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const setSpec = (i: number, p: Partial<{ k: string; v: string; sub: string }>) => up({ specRows: v.specRows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  const move = <T,>(xs: T[], i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= xs.length) return xs;
    const out = [...xs];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("seriesId", String(seriesId));
        fd.set("data", JSON.stringify(v));
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-5"
    >
      <p className="text-xs leading-5 text-stone-600">
        表の値で使える項目：{tokens.map((t) => `{${t}}`).join(" ")} {"{シリーズ} {保証} {sku}"}。{"{CPU.説明}"} のように書けます。[ … ] で囲むと、中の項目が空のとき丸ごと消えます。
        保存すると、上の「作る画像」が新しい内容で作り直す画像になります（できている画像はそのまま残り、名前の違う画像が新しくできます）。
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={v.on} onChange={(e) => up({ on: e.target.checked })} />
        このシリーズの画像を作る
      </label>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">置く位置</legend>
        <div className="flex flex-wrap gap-4">
          {GEN_KINDS.map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <span className="text-stone-600">{GEN_NAMES[k]}</span>
              <select value={v.slots[k]} onChange={(e) => up({ slots: { ...v.slots, [k]: e.target.value } })} className={small}>
                <option value="">作らない</option>
                {SLOTS.map((sl) => (
                  <option key={sl} value={sl}>
                    {sl}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">ヒーロー</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="シリーズ名の表示" hint="空ならシリーズ名">
            <input value={v.seriesText} onChange={(e) => up({ seriesText: e.target.value })} className={box} />
          </Field>
          <Field label="ケースの大きさ（%）" hint="80〜140。空なら120">
            <input inputMode="numeric" value={numText(v.heroScale)} onChange={(e) => up({ heroScale: toNum(e.target.value) })} className={box} />
          </Field>
        </div>
        <Field label="見出し" hint="改行でそのまま折り返す">
          <textarea rows={3} value={v.heroLines} onChange={(e) => up({ heroLines: e.target.value })} className={box} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.heroCut} onChange={(e) => up({ heroCut: e.target.checked })} />
          ケースの写真の背景を切り抜く
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-stone-600">表の行</span>
          {v.heroRows.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <input aria-label={`ヒーローの表の${i + 1}行目の見出し`} value={r.k} onChange={(e) => setHero(i, { k: e.target.value })} className={keyBox} />
              <input aria-label={`ヒーローの表の${i + 1}行目の値`} value={r.v} onChange={(e) => setHero(i, { v: e.target.value })} className={valBox} />
              <button type="button" onClick={() => up({ heroRows: move(v.heroRows, i, -1) })} className={`${sub} shrink-0`} aria-label="上へ">
                ↑
              </button>
              <button type="button" onClick={() => up({ heroRows: v.heroRows.filter((_, j) => j !== i) })} className={`${sub} shrink-0 whitespace-nowrap`}>
                消す
              </button>
            </div>
          ))}
          <div>
            <button type="button" disabled={v.heroRows.length >= 12} onClick={() => up({ heroRows: [...v.heroRows, { k: "", v: "" }] })} className={sub}>
              行を足す
            </button>
          </div>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">スペック表</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="題" hint="空なら「製品詳細スペック」">
            <input value={v.specTitle} onChange={(e) => up({ specTitle: e.target.value })} className={box} />
          </Field>
          <Field label="型番" hint="空なら {sku}">
            <input value={v.model} onChange={(e) => up({ model: e.target.value })} className={mono} />
          </Field>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-stone-600">表の行（見出し・値・小さい字）</span>
          {v.specRows.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <input aria-label={`スペック表の${i + 1}行目の見出し`} value={r.k} onChange={(e) => setSpec(i, { k: e.target.value })} className={keyBox} />
              <input aria-label={`スペック表の${i + 1}行目の値`} value={r.v} onChange={(e) => setSpec(i, { v: e.target.value })} className={valBox} />
              <input aria-label={`スペック表の${i + 1}行目の小さい字`} value={r.sub} onChange={(e) => setSpec(i, { sub: e.target.value })} placeholder="小さい字" className={subBox} />
              <button type="button" onClick={() => up({ specRows: move(v.specRows, i, -1) })} className={`${sub} shrink-0`} aria-label="上へ">
                ↑
              </button>
              <button type="button" onClick={() => up({ specRows: v.specRows.filter((_, j) => j !== i) })} className={`${sub} shrink-0 whitespace-nowrap`}>
                消す
              </button>
            </div>
          ))}
          <div>
            <button type="button" disabled={v.specRows.length >= 30} onClick={() => up({ specRows: [...v.specRows, { k: "", v: "", sub: "" }] })} className={sub}>
              行を足す
            </button>
          </div>
        </div>
        <Field label="注記" hint="1行ずつ表の下に出る">
          <textarea rows={2} value={v.specNotes} onChange={(e) => up({ specNotes: e.target.value })} className={box} />
        </Field>
      </fieldset>
      <Save pending={pending} s={s} label="画像の文言を保存する" />
    </form>
  );
}

/** 共通の文言：測定するゲーム3つ・グラボ紹介の注記・CPU の仕様の見出し4つ */
export function SharedGenForm({ initial }: { initial: SharedGenInput }) {
  const [s, act, pending] = useActionState(saveSharedImageGenAction, null);
  const [v, setV] = useState<SharedGenInput>(initial);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("data", JSON.stringify(v));
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <span className="text-sm text-stone-600">グラボ紹介で fps を載せるゲーム（名前・条件）</span>
        {v.games.map((g, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="w-14 shrink-0 text-xs text-stone-500">ゲーム{i + 1}</span>
            <input aria-label={`ゲーム${i + 1}の名前`} value={g.game} onChange={(e) => setV({ ...v, games: v.games.map((x, j) => (j === i ? { ...x, game: e.target.value } : x)) })} className={box} />
            <input
              aria-label={`ゲーム${i + 1}の条件`}
              value={g.cond}
              placeholder="例：WQHD・最高画質"
              onChange={(e) => setV({ ...v, games: v.games.map((x, j) => (j === i ? { ...x, cond: e.target.value } : x)) })}
              className={box}
            />
          </div>
        ))}
        <p className="text-xs text-stone-500">fps の実測値は、出品用の部品（グラボ）の画面で入れます。</p>
      </div>
      <Field label="グラボ紹介の注記" hint="1行ずつ出る">
        <textarea rows={2} value={v.gpuNotes} onChange={(e) => setV({ ...v, gpuNotes: e.target.value })} className={box} />
      </Field>
      <div className="flex flex-col gap-1">
        <span className="text-sm text-stone-600">CPU 紹介の仕様の見出し（4つ）</span>
        <div className="grid gap-2 sm:grid-cols-4">
          {v.cpuSpecs.map((c, i) => (
            <input key={i} aria-label={`CPU の仕様の見出し${i + 1}`} value={c} onChange={(e) => setV({ ...v, cpuSpecs: v.cpuSpecs.map((x, j) => (j === i ? e.target.value : x)) })} className={box} />
          ))}
        </div>
      </div>
      <Save pending={pending} s={s} label="共通の文言を保存する" />
    </form>
  );
}

/** 出品用の部品の画像の文言（ケース・CPU・グラボ） */
export function PartImageForm({ partId, initial, games, cpuSpecs, auto }: { partId: number; initial: PartImageInput; games: string[]; cpuSpecs: string[]; auto: Record<string, string> }) {
  const [s, act, pending] = useActionState(savePartImageAction, null);
  const [v, setV] = useState<PartImageInput>(initial);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const fd = new FormData();
    fd.set("partId", String(partId));
    fd.set("data", JSON.stringify(v));
    startTransition(() => act(fd));
  };
  if (v.kind === "case")
    return (
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="メイン画像でのケースの大きさ（px）" hint="800〜1600。空なら1430">
          <input inputMode="numeric" value={numText(v.size)} onChange={(e) => setV({ ...v, size: toNum(e.target.value) })} className={`${box} max-w-40`} />
        </Field>
        <Save pending={pending} s={s} />
      </form>
    );
  if (v.kind === "cpu") {
    const up = (p: Partial<typeof v>) => setV({ ...v, ...p });
    return (
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="CPU の名前" hint={`空なら「${auto.model ?? ""}」`}>
            <input value={v.model} onChange={(e) => up({ model: e.target.value })} className={box} />
          </Field>
          <Field label="型番（大きい字）" hint={`改行で2行。空なら「${(auto.num ?? "").replace(/\n/g, " ")}」`}>
            <textarea rows={2} value={v.num} onChange={(e) => up({ num: e.target.value })} className={box} />
          </Field>
        </div>
        <Field label="見出し" hint="改行で折り返す">
          <textarea rows={2} value={v.h} onChange={(e) => up({ h: e.target.value })} className={box} />
        </Field>
        <Field label="本文">
          <textarea rows={3} value={v.body} onChange={(e) => up({ body: e.target.value })} className={box} />
        </Field>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-stone-600">仕様（見出しは出品台帳の共通の文言）</span>
          <div className="grid gap-2 sm:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <label key={i} className="flex flex-col gap-0.5 text-xs text-stone-500">
                {cpuSpecs[i] || `（見出し${i + 1}なし）`}
                <input value={v.specs[i]} disabled={!cpuSpecs[i]} onChange={(e) => up({ specs: v.specs.map((x, j) => (j === i ? e.target.value : x)) })} className={box} />
              </label>
            ))}
          </div>
        </div>
        <Field label="注記">
          <input value={v.note} onChange={(e) => up({ note: e.target.value })} className={box} />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field label="写真の横の位置（%）" hint="0〜100。空なら50">
            <input inputMode="numeric" value={numText(v.px)} onChange={(e) => up({ px: toNum(e.target.value) })} className={`${box} max-w-28`} />
          </Field>
          <Field label="縦の位置（%）" hint="空なら50">
            <input inputMode="numeric" value={numText(v.py)} onChange={(e) => up({ py: toNum(e.target.value) })} className={`${box} max-w-28`} />
          </Field>
          <Field label="拡大（%）" hint="100〜400">
            <input inputMode="numeric" value={numText(v.pz)} onChange={(e) => up({ pz: toNum(e.target.value) })} className={`${box} max-w-28`} />
          </Field>
        </div>
        <Save pending={pending} s={s} />
      </form>
    );
  }
  const up = (p: Partial<typeof v>) => setV({ ...v, ...p });
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="ブランド" hint={`空なら「${auto.brand ?? ""}」`}>
          <input value={v.brand} onChange={(e) => up({ brand: e.target.value })} className={box} />
        </Field>
        <Field label="グラボの名前" hint={`空なら「${auto.name ?? ""}」`}>
          <input value={v.name} onChange={(e) => up({ name: e.target.value })} className={box} />
        </Field>
        <Field label="名前のあとの文字" hint="例：搭載">
          <input value={v.suffix} onChange={(e) => up({ suffix: e.target.value })} className={box} />
        </Field>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-sm text-stone-600">fps の実測値（ゲームは出品台帳の共通の文言）</span>
        <div className="grid gap-2 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <label key={i} className="flex flex-col gap-0.5 text-xs text-stone-500">
              {games[i] || `（ゲーム${i + 1}なし）`}
              <input inputMode="numeric" value={numText(v.fps[i])} disabled={!games[i]} onChange={(e) => up({ fps: v.fps.map((x, j) => (j === i ? toNum(e.target.value) : x)) })} className={box} />
            </label>
          ))}
        </div>
      </div>
      <Save pending={pending} s={s} />
    </form>
  );
}
