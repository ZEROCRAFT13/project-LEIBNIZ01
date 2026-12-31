"use client";

import { startTransition, useActionState, useState } from "react";
import { productRecAction } from "../actions";
import { SP_MATCH_LABEL, spTargetLine, type CategoryRefine, type SpProductMatch, type SpTarget } from "@/lib/amazon-ads/create-calc";

// SP の商品ターゲティングの狙う先。欄に1行ずつ書く（候補から選んで入れられる）

const input = "rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm";

export function ProductTargetsSection({ chosen, value, onChange }: { chosen: string[]; value: string; onChange: (v: string) => void }) {
  const [rec, recRun, recPending] = useActionState(productRecAction, null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [match, setMatch] = useState<SpProductMatch>("PRODUCT_EXACT");
  const [price, setPrice] = useState({ min: "", max: "" });
  const [rating, setRating] = useState("");
  const toggle = (key: string, on: boolean) =>
    setPicked((cur) => {
      const next = new Set(cur);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const addPicked = () => {
    if (!rec?.ok) return;
    // 絞り込みは、欄に入れたカテゴリの行に書く（値の確かめは保存のとき）
    const refine: CategoryRefine = {
      ...(price.min ? { priceMin: Number(price.min) } : {}),
      ...(price.max ? { priceMax: Number(price.max) } : {}),
      ...(rating ? { ratingMin: Number(rating) } : {}),
    };
    const targets: SpTarget[] = [
      ...rec.categories.filter((c) => picked.has(`c:${c.id}`)).map((c): SpTarget => ({ type: "category", id: c.id, label: c.name, source: "amazon", bid: null, ...(Object.keys(refine).length > 0 ? { refine } : {}) })),
      ...rec.products.filter((p) => picked.has(`a:${p.asin}`)).map((p): SpTarget => ({ type: "asin", id: p.asin, matchType: match, label: p.theme, source: "amazon", bid: null })),
      ...rec.own.filter((o) => picked.has(`o:${o.asin}`)).map((o): SpTarget => ({ type: "asin", id: o.asin, matchType: match, label: `${o.skuCode} ${o.name}`, source: "own", bid: null })),
    ];
    // 欄にもうある ASIN・カテゴリは足さない
    const have = new Set(value.split(/\r?\n/).map((l) => l.split(/[,，\t]/)[0].normalize("NFKC").replace(/\s+/g, "").toUpperCase()));
    const lines = targets.filter((t) => !have.has(t.type === "asin" ? t.id : `カテゴリ:${t.id}`.toUpperCase())).map(spTargetLine);
    onChange([value.trim(), ...lines].filter(Boolean).join("\n"));
    setPicked(new Set());
  };
  const box = (key: string) => <input type="checkbox" checked={picked.has(key)} onChange={(e) => toggle(key, e.target.checked)} />;
  return (
    <section className="flex flex-col gap-2 text-sm">
      <label className="flex flex-col gap-1.5">
        <span className="font-bold">狙う先（1行に1つ）</span>
        <textarea
          name="targets"
          rows={6}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${input} font-mono text-xs leading-5`}
          placeholder={"B0XXXXXXXX, [競合] メモ\nB0XXXXXXXX, 広げる, 40\nカテゴリ:123456789, 価格100000-250000, 評価4以上, [おすすめ] デスクトップパソコン"}
        />
        <span className="text-xs leading-5 text-stone-600">
          ASIN か「カテゴリ:番号」。カテゴリには「価格100000-250000」「評価4以上」を付けて絞り込めます。ASIN に「広げる」を付けると似た商品にも出します（付けなければその商品だけ）。数字は入札（円。なければ上の入札）。広告する商品が1つだけのときは、その商品そのものは狙えません。
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={recPending || chosen.length === 0}
          onClick={() => {
            const fd = new FormData();
            for (const id of chosen) fd.append("listingId", id);
            startTransition(() => recRun(fd));
          }}
          className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium disabled:opacity-60"
        >
          {recPending ? "読んでいます…" : "狙う先の候補を見る"}
        </button>
        <span className="text-xs text-stone-600">Amazon のおすすめ（カテゴリ・商品）と、自社のほかの機種を出します（読むだけ）。</span>
      </div>
      {rec && !rec.ok && <p className="text-[#8a1c12]">{rec.message}</p>}
      {rec?.ok && (
        <div className="flex flex-col gap-3 rounded-md border border-stone-300 bg-white px-3 py-2">
          {rec.note && <p className="text-xs text-[#7a2e05]">{rec.note}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2">
              ASIN を入れるとき
              <select value={match} onChange={(e) => setMatch(e.target.value as SpProductMatch)} className={input}>
                {(["PRODUCT_EXACT", "PRODUCT_SIMILAR"] as const).map((m) => (
                  <option key={m} value={m}>
                    {SP_MATCH_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={addPicked} disabled={picked.size === 0} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-50">
              選んだ {picked.size}件を狙う先に入れる
            </button>
          </div>
          {rec.categories.length > 0 && (
            <fieldset className="flex flex-col gap-1">
              <legend className="font-bold">おすすめのカテゴリ</legend>
              <div className="flex flex-wrap items-center gap-2">
                価格
                <input type="number" min={0} aria-label="価格の下限（円）" value={price.min} onChange={(e) => setPrice({ ...price, min: e.target.value })} className={`${input} w-28 text-right font-mono`} />
                〜
                <input type="number" min={1} aria-label="価格の上限（円）" value={price.max} onChange={(e) => setPrice({ ...price, max: e.target.value })} className={`${input} w-28 text-right font-mono`} />
                円
                <select aria-label="評価" value={rating} onChange={(e) => setRating(e.target.value)} className={input}>
                  <option value="">評価は問わない</option>
                  {[4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      評価{n}以上
                    </option>
                  ))}
                </select>
                <span className="text-xs text-stone-600">の商品だけに絞って入れる（空なら絞らない）</span>
              </div>
              <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
                {rec.categories.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-center gap-2">
                      {box(`c:${c.id}`)}
                      <span>{c.name}</span>
                      <span className="truncate text-xs text-stone-500">{c.path}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          {rec.products.length > 0 && (
            <fieldset className="flex flex-col gap-1">
              <legend className="font-bold">おすすめの商品</legend>
              <ul className="grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
                {rec.products.map((p) => (
                  <li key={p.asin}>
                    <label className="flex items-center gap-2">
                      {box(`a:${p.asin}`)}
                      <a href={`https://www.amazon.co.jp/dp/${p.asin}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-blue-800 hover:underline">
                        {p.asin}
                      </a>
                      <span className="truncate text-xs text-stone-500">{p.theme}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          {rec.own.length > 0 && (
            <fieldset className="flex flex-col gap-1">
              <legend className="font-bold">自社のほかの機種（よそに流れないように守る）</legend>
              <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
                {rec.own.map((o) => (
                  <li key={o.asin}>
                    <label className="flex items-center gap-2">
                      {box(`o:${o.asin}`)}
                      <span className="font-mono text-xs">{o.skuCode}</span>
                      <span className="font-mono text-xs text-stone-500">{o.asin}</span>
                      <span className="truncate">{o.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          )}
          {rec.categories.length + rec.products.length + rec.own.length === 0 && <p className="text-xs text-stone-600">候補がありませんでした。</p>}
        </div>
      )}
    </section>
  );
}
