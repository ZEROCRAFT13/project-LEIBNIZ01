"use client";

import { startTransition, useActionState, useState } from "react";
import { alignSkusAction, saveTemplatesAction, setFeatAction, type SimpleState } from "./actions";

// タイトル・SKU・説明文の入力（値が消えないよう onSubmit / startTransition で送る）

function Msg({ s }: { s: SimpleState }) {
  if (!s) return null;
  return (
    <span role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {s.message}
    </span>
  );
}

const area = "w-full rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 font-mono text-xs leading-5";

export function TemplatesForm({
  seriesId,
  initial,
  tokens,
}: {
  seriesId: number;
  initial: { titleTpl: string; parentTitleTpl: string; skuTpl: string; desc: { bullets: string[]; highlight: string; body: string } };
  tokens: string[];
}) {
  const [s, act, pending] = useActionState(saveTemplatesAction, null);
  const [v, setV] = useState({
    titleTpl: initial.titleTpl,
    parentTitleTpl: initial.parentTitleTpl,
    skuTpl: initial.skuTpl,
    bullets: [0, 1, 2, 3, 4].map((i) => initial.desc.bullets[i] ?? ""),
    highlight: initial.desc.highlight,
    body: initial.desc.body,
  });
  const row = (label: string, el: React.ReactNode, key?: number) => (
    <label key={key} className="flex flex-col gap-1 text-sm">
      <span className="text-stone-600">{label}</span>
      {el}
    </label>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("seriesId", String(seriesId));
        fd.set("titleTpl", v.titleTpl);
        fd.set("parentTitleTpl", v.parentTitleTpl);
        fd.set("skuTpl", v.skuTpl);
        v.bullets.forEach((b, i) => fd.set(`bullet${i}`, b));
        fd.set("highlight", v.highlight);
        fd.set("body", v.body);
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-3"
    >
      <p className="text-xs leading-5 text-stone-600">
        使える項目：{tokens.map((t) => `{${t}}`).join(" ")} {"{シリーズ} {シリーズコード} {保証} {ブランド} {sku} {title}"}。書き方は {"{CPU.amazon} {メモリ.code} {メモリ.単体} {OS.説明} {CPU.ソケット}"} など。
        説明文では [ … {"{SSD2}"} … ] のように角かっこで囲むと、中の項目が空のとき丸ごと消えます。{"{特長}"} は構成ごとの文です。
      </p>
      {row("タイトルの型", <input value={v.titleTpl} onChange={(e) => setV({ ...v, titleTpl: e.target.value })} className={area} />)}
      {row("親のタイトルの型", <input value={v.parentTitleTpl} onChange={(e) => setV({ ...v, parentTitleTpl: e.target.value })} className={area} />)}
      {row("SKU の型", <input value={v.skuTpl} onChange={(e) => setV({ ...v, skuTpl: e.target.value })} className={area} />)}
      {v.bullets.map((b, i) =>
        row(
          `箇条書き${i + 1}`,
          <textarea rows={2} value={b} onChange={(e) => setV({ ...v, bullets: v.bullets.map((x, j) => (j === i ? e.target.value : x)) })} className={area} />,
          i,
        ),
      )}
      {row("商品のハイライト", <textarea rows={2} value={v.highlight} onChange={(e) => setV({ ...v, highlight: e.target.value })} className={area} />)}
      {row("商品説明", <textarea rows={6} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} className={area} />)}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
          {pending ? "保存しています…" : "型を保存する"}
        </button>
        <Msg s={s} />
      </div>
    </form>
  );
}

export function FeatForm({ childId, feat }: { childId: number; feat: string }) {
  const [s, act, pending] = useActionState(setFeatAction, null);
  const [text, setText] = useState(feat);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("childId", String(childId));
        fd.set("feat", text);
        startTransition(() => act(fd));
      }}
      className="flex flex-col gap-1"
    >
      <label className="text-xs text-stone-600" htmlFor={`feat-${childId}`}>
        {"{特長}"}（この構成だけの文。{"{グラボ}"} などの項目も書けます）
      </label>
      <textarea id={`feat-${childId}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} className={area} />
      <div className="flex items-center gap-2">
        <button type="submit" disabled={pending || text === feat} className="rounded-md border border-[#cfcfc8] bg-white px-3 py-1 text-xs disabled:opacity-60">
          特長を保存
        </button>
        <Msg s={s} />
      </div>
    </form>
  );
}

export function AlignSkusButton({ seriesId, count }: { seriesId: number; count: number }) {
  const [s, act, pending] = useActionState(alignSkusAction, null);
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending || count === 0}
        onClick={() => {
          if (!window.confirm(`${count} 件の SKU を型どおりに変えます（まだ機種を作っていない・未登録のものだけ）。よろしいですか？`)) return;
          const fd = new FormData();
          fd.set("seriesId", String(seriesId));
          startTransition(() => act(fd));
        }}
        className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3 text-sm disabled:opacity-60"
      >
        {pending ? "そろえています…" : `SKU を型どおりにする（${count}件）`}
      </button>
      <Msg s={s} />
    </div>
  );
}
