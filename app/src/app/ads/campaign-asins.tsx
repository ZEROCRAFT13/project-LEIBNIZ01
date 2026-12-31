"use client";

import { useState } from "react";
import type { CampaignListing } from "@/lib/amazon-ads/campaigns";
import { LIMITS } from "@/lib/amazon-ads/create-calc";

const btn = "inline-flex min-h-8 items-center rounded-md border px-3 text-sm font-medium no-underline";

/** キャンペーンの名前を押すと、広告している ASIN の一覧を開く。コピーするか、同じ出品で新しい広告を作る */
export function CampaignAsins({ name, listings }: { name: string; listings: CampaignListing[] }) {
  const [message, setMessage] = useState("");
  if (listings.length === 0) return <>{name}</>;
  const asins = [...new Set(listings.map((l) => l.asin))];
  const ids = listings.flatMap((l) => (l.listingId === null ? [] : [l.listingId]));
  const qs = new URLSearchParams(ids.slice(0, LIMITS.listingsMax).map((id) => ["listing", String(id)]));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(asins.join("\n"));
      setMessage(`${asins.length}件をコピーしました。`);
    } catch {
      setMessage("コピーできませんでした。一覧を選んでコピーしてください。");
    }
  };
  return (
    <details className="inline-block align-top">
      <summary className="cursor-pointer text-blue-800">
        {name}
        <span className="ml-1 text-xs text-stone-600">（ASIN {asins.length}件）</span>
      </summary>
      <div className="mt-2 flex w-[34rem] max-w-full flex-col gap-2 rounded-md border border-stone-300 bg-stone-50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {ids.length > 0 && (
            <a href={`/ads/new?${qs.toString()}`} className={`${btn} border-blue-800 bg-blue-800 text-white`}>
              この出品で新しい広告を作る
            </a>
          )}
          <button type="button" onClick={copy} className={`${btn} border-[#cfcfc8] bg-white`}>
            ASIN をコピー
          </button>
          <span role="status" className="text-xs">
            {message}
          </span>
        </div>
        {ids.length > LIMITS.listingsMax && <p className="text-xs text-[#7a2e05]">1つの広告に入れられるのは{LIMITS.listingsMax}件までなので、新しい広告には最初の{LIMITS.listingsMax}件だけが入ります。</p>}
        {ids.length < listings.length && <p className="text-xs text-[#7a2e05]">機種にひもづいていない出品は、新しい広告に入りません。</p>}
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto text-xs">
          {listings.map((l) => (
            <li key={`${l.listingId ?? ""}:${l.asin}`} className="flex gap-2">
              <span className="font-mono">{l.asin}</span>
              <span className="text-stone-600">{l.skuCode ? `${l.skuCode} ${l.skuName}` : "機種にひもづいていません"}</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
