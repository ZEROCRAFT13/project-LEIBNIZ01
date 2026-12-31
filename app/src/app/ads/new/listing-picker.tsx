"use client";

import { useState } from "react";
import { LIMITS } from "@/lib/amazon-ads/create-calc";
import { addPicks, filterListings, groupListings, parseSearch, unknownAsins, type PickListing, type PickSort } from "@/lib/amazon-ads/listing-picks-calc";

const btn = "inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3 text-sm font-medium disabled:opacity-60";

/** 広告する出品を選ぶ：シリーズと言葉で絞り込み、出ているものをまとめて選ぶ。絞り込みで隠れても、選んだものは残る */
export function ListingPicker({ listings, picks, onChange }: { listings: PickListing[]; picks: string[]; onChange: (picks: string[]) => void }) {
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sort, setSort] = useState<PickSort>("sku");
  const [dropped, setDropped] = useState(0);
  const groups = groupListings(listings);
  const group = groups.find((g) => g.key === groupKey) ?? null;
  const shown = filterListings(listings, { group, text, sort, picks });
  const unknown = unknownAsins(listings, text);
  const search = (v: string) => {
    setText(v);
    // ASIN を貼ったら、シリーズの絞り込みで隠れないようにする
    if (parseSearch(v).asins.length > 0) setGroupKey(null);
  };
  const shownIds = shown.map((l) => String(l.id));
  const picked = new Set(picks);
  const mixed = new Set(listings.filter((l) => picked.has(String(l.id))).map((l) => l.kind)).size > 1;
  const change = (next: string[], over = 0) => {
    setDropped(over);
    onChange(next);
  };
  return (
    <fieldset className="flex flex-col gap-2 text-sm">
      <legend className="mb-1 font-bold">広告する機種（出品）・複数選べます</legend>
      {/* 一覧のチェックは絞り込みで消えるので、送る値は別に持つ（選んだ順） */}
      {picks.map((id) => (
        <input key={id} type="hidden" name="listingId" value={id} />
      ))}
      <div role="group" aria-label="シリーズで絞り込む" className="flex flex-wrap gap-2">
        {[{ key: null, label: "すべて", ids: listings }, ...groups].map((g) => (
          <button
            key={g.key ?? "all"}
            type="button"
            aria-pressed={groupKey === g.key}
            onClick={() => setGroupKey(g.key)}
            className={`inline-flex min-h-9 items-center rounded-full border px-3 text-sm ${groupKey === g.key ? "border-blue-800 bg-blue-800 text-white" : "border-[#cfcfc8] bg-white"}`}
          >
            {g.label}（{g.ids.length}）
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={text}
          onChange={(e) => search(e.target.value)}
          // 1行の欄に貼ると改行が消えて ASIN がつながるので、空白に直して入れる
          onPaste={(e) => {
            const v = e.clipboardData.getData("text");
            if (!/[\r\n\t]/.test(v)) return;
            e.preventDefault();
            search(`${text} ${v.replace(/\s+/g, " ")}`.trim());
          }}
          // 検索の欄で Enter を押しても、下書きを保存しない
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
          aria-label="出品を探す"
          placeholder="SKU・商品名で探す（例：5070 32GB）。ASIN はまとめて貼れます"
          className="min-w-56 flex-1 rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm"
        />
        <label className="flex items-center gap-2">
          並べ替え
          <select value={sort} onChange={(e) => setSort(e.target.value as PickSort)} className="rounded-md border border-[#cfcfc8] bg-white px-3 py-2 text-sm">
            <option value="sku">SKU の順</option>
            <option value="name">商品名の順</option>
            <option value="picked">選んだものを上に</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={shownIds.every((id) => picked.has(id))}
          onClick={() => {
            const r = addPicks(picks, shownIds, LIMITS.listingsMax);
            change(r.picks, r.dropped);
          }}
          className={btn}
        >
          出ている{shown.length}件をすべて選ぶ
        </button>
        <button type="button" disabled={picks.length === 0} onClick={() => change([])} className={btn}>
          選択をすべて外す
        </button>
        <span role="status" className="font-bold">
          {picks.length}件を選択中（{LIMITS.listingsMax}件まで）
        </span>
      </div>
      {dropped > 0 && (
        <p role="alert" className="text-[#8a1c12]">
          1つの広告に入れられるのは{LIMITS.listingsMax}件までなので、{dropped}件は選んでいません。絞り込んで、広告を分けてください。
        </p>
      )}
      {mixed && (
        <p role="alert" className="text-[#8a1c12]">
          PC と小物（部品の出品）が混ざっています。別々の広告にしてください。
        </p>
      )}
      {unknown.length > 0 && (
        <p role="alert" className="break-all text-[#7a2e05]">
          広告できる出品にない ASIN：{unknown.join("、")}
        </p>
      )}
      <ul className="flex max-h-80 flex-col gap-1 overflow-y-auto rounded-md border border-[#cfcfc8] bg-white px-3 py-2">
        {shown.length === 0 && <li className="text-stone-600">合う出品がありません。</li>}
        {shown.map((l) => (
          <li key={l.id}>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={picked.has(String(l.id))}
                onChange={(e) => change(e.target.checked ? [...picks, String(l.id)] : picks.filter((x) => x !== String(l.id)))}
              />
              <span className="font-mono text-xs">{l.skuCode}</span>
              <span className="text-xs text-stone-600">
                {l.fulfillment.toUpperCase()}・{l.sellerSku}・{l.asin}
              </span>
              <span className="truncate">{l.skuName}</span>
            </label>
          </li>
        ))}
      </ul>
      <span className="text-xs text-stone-600">
        親 ASIN には広告を出せないので、バリエーション（子）の出品を選びます。選んだ出品はすべて同じキャンペーン・広告グループに入ります。
      </span>
    </fieldset>
  );
}
