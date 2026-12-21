"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// 出品台帳の上のタブ（前の出品台帳と同じ並び）。ページは分かれているが、タブで切り替える

const TABS: { href: string; label: string; match: (p: string) => boolean }[] = [
  { href: "/listing", label: "シリーズ", match: (p) => p === "/listing" || p.startsWith("/listing/series") },
  { href: "/listing/parts", label: "パーツ原価", match: (p) => p.startsWith("/listing/parts") },
  { href: "/listing/media", label: "画像の素材", match: (p) => p.startsWith("/listing/media") },
  { href: "/listing/export", label: "出力", match: (p) => p.startsWith("/listing/export") },
  { href: "/listing/variance", label: "見込みと実績", match: (p) => p.startsWith("/listing/variance") },
  { href: "/listing/import", label: "取り込み", match: (p) => p.startsWith("/listing/import") },
  { href: "/listing/settings", label: "設定", match: (p) => p.startsWith("/listing/settings") },
];

export function ListingTabs() {
  const path = usePathname();
  return (
    <nav aria-label="出品台帳" className="sticky top-0 z-20 flex items-stretch gap-1 overflow-x-auto border-b border-stone-300 bg-white px-4 sm:px-8">
      <span className="mr-3 flex items-center whitespace-nowrap py-3 text-sm font-bold">出品台帳</span>
      {TABS.map((t) => {
        const cur = t.match(path);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={cur ? "page" : undefined}
            className={`-mb-px flex items-center whitespace-nowrap border-b-2 px-3 text-sm ${cur ? "border-[#1f4fd1] font-semibold text-[#1f4fd1]" : "border-transparent text-stone-600 hover:text-stone-900"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** シリーズの切り替え（上に並べる）と、シリーズの中のタブ（構成と売価・タイトルと説明文・商品画像） */
export function SeriesSwitch({ series }: { series: { id: number; name: string; code: string | null; children: number }[] }) {
  const path = usePathname();
  const m = /^\/listing\/series\/(\d+)(\/[a-z]+)?/.exec(path);
  const curId = m ? Number(m[1]) : null;
  const sub = m?.[2] ?? "";
  const SUBS = [
    { sub: "", label: "構成と売価" },
    { sub: "/texts", label: "タイトル・SKU・説明文" },
    { sub: "/images", label: "商品画像" },
    { sub: "/settings", label: "シリーズの設定" },
  ];
  return (
    <div className="flex flex-col gap-3 px-4 pt-4 sm:px-8">
      <div className="flex flex-wrap gap-2">
        {series.map((s) => {
          const cur = s.id === curId;
          return (
            <Link
              key={s.id}
              href={`/listing/series/${s.id}${sub}`}
              aria-current={cur ? "true" : undefined}
              className={`flex min-w-44 flex-col rounded-lg border bg-white px-3 py-2 text-left ${cur ? "border-[#1f4fd1] shadow-[inset_3px_0_0_#1f4fd1]" : "border-stone-300 hover:border-stone-500"}`}
            >
              <b className="text-sm">{s.name}</b>
              <span className="text-xs text-stone-500">
                {s.code ? <span className="font-mono">{s.code}</span> : null} 子 {s.children}
              </span>
            </Link>
          );
        })}
      </div>
      {curId !== null && (
        <div role="tablist" className="flex gap-1 border-b border-stone-300">
          {SUBS.map((x) => {
            const cur = x.sub === sub;
            return (
              <Link
                key={x.sub}
                role="tab"
                aria-selected={cur}
                href={`/listing/series/${curId}${x.sub}`}
                className={`-mb-px border-b-2 px-3 py-2 text-sm ${cur ? "border-stone-900 font-semibold" : "border-transparent text-stone-600 hover:text-stone-900"}`}
              >
                {x.label}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
