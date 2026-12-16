import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getSeriesTexts } from "@/lib/listing/texts";
import { AlignSkusButton, FeatForm, TemplatesForm } from "../../../text-forms";

export const metadata: Metadata = { title: "タイトル・SKU・説明文 | 出品台帳 | ZERO-BIT" };

export default function TextsPage({ params }: PageProps<"/listing/series/[id]/texts">) {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <Texts params={params} />
      </Suspense>
    </main>
  );
}

async function Texts({ params }: { params: PageProps<"/listing/series/[id]/texts">["params"] }) {
  const [, { id }] = await Promise.all([requireManager("/listing"), params]);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) notFound();
  const t = await getSeriesTexts(n);
  if (!t) notFound();
  const enabled = t.children.filter((c) => c.enabled);
  const changes = t.children.filter((c) => c.skuAuto && c.sku && c.sku !== c.storedSku).length + (t.parent.auto && t.parent.sku !== t.parent.storedSku ? 1 : 0);
  const errors = enabled.filter((c) => c.issues.some((i) => i.level === "error")).length;
  return (
    <>
      <Link href={`/listing/series/${t.id}`} className="text-sm text-blue-800 hover:underline">
        ← {t.name}
      </Link>
      <h1 className="text-2xl font-bold">タイトル・SKU・説明文</h1>
      <Card title="親">
        <dl className="grid gap-x-6 gap-y-2 px-5 py-4 text-sm sm:grid-cols-[8rem_1fr]">
          <dt className="text-stone-600">親 SKU</dt>
          <dd className="font-mono text-xs">
            {t.parent.sku || "—"} {t.parent.live && <Tag tone="green">登録済み</Tag>}
            {t.parent.auto && t.parent.sku !== t.parent.storedSku && <span className="ml-2 text-[#7a2e05]">（今は {t.parent.storedSku || "空"}）</span>}
          </dd>
          <dt className="text-stone-600">親のタイトル</dt>
          <dd>{t.parent.title || "—"}</dd>
        </dl>
        {t.seriesIssues.length > 0 && (
          <ul className="flex flex-col gap-1 px-5 pb-4 text-sm text-[#7a2e05]">
            {t.seriesIssues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="子の構成" aside={`出品する ${enabled.length}・直すもの ${errors}`}>
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 text-sm">
          <p className="max-w-3xl leading-6 text-stone-700">
            タイトル・SKU・説明文は下の型から作ります（台帳と同じ）。SKU が自動の構成は型どおりの SKU を出します。保存するのは「SKU を型どおりにする」を押したときです（登録済み・機種を作った構成の SKU は変えません）。
          </p>
          <AlignSkusButton seriesId={t.id} count={changes} />
        </div>
        <ul className="flex flex-col divide-y divide-stone-100 px-5 py-3">
          {t.children.map((c) => (
            <li key={c.id} className={`flex flex-col gap-1.5 py-3 ${c.enabled ? "" : "opacity-50"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{c.sku || "（SKU なし）"}</span>
                {c.skuAuto && c.sku !== c.storedSku && <Tag tone="amber">今は {c.storedSku || "空"}</Tag>}
                {!c.skuAuto && <Tag>SKU 固定</Tag>}
                {c.live && <Tag tone="green">登録済み</Tag>}
                {!c.enabled && <Tag>出品しない</Tag>}
                <span className="text-xs text-stone-500">{c.label}</span>
              </div>
              <p className="text-sm">
                {c.title || <span className="text-stone-400">（タイトルなし）</span>}
                <span className={`ml-2 text-xs ${Array.from(c.title).length > t.titleLimit ? "text-[#7a2e05]" : "text-stone-500"}`}>{Array.from(c.title).length}文字</span>
              </p>
              {c.issues.length > 0 && (
                <ul className="text-xs">
                  {c.issues.map((i) => (
                    <li key={i.code + i.message} className={i.level === "error" ? "text-[#8a1c12]" : "text-[#7a2e05]"}>
                      {i.message}
                    </li>
                  ))}
                </ul>
              )}
              <details className="text-sm">
                <summary className="cursor-pointer text-xs text-blue-800">説明文{c.desc.empty ? "（型がありません）" : `（箇条書き ${c.desc.total}文字）`}と特長</summary>
                <div className="mt-2 flex flex-col gap-2 rounded-md bg-stone-50 p-3">
                  {!c.desc.empty && (
                    <>
                      <ul className="list-disc pl-5 text-sm leading-6">
                        {c.desc.bullets.filter(Boolean).map((b, i) => (
                          <li key={i}>{b}</li>
                        ))}
                      </ul>
                      {c.desc.highlight && <p className="text-sm">ハイライト：{c.desc.highlight}</p>}
                      {c.desc.bodyText && <p className="whitespace-pre-wrap text-sm leading-6 text-stone-700">{c.desc.bodyText}</p>}
                    </>
                  )}
                  <FeatForm childId={c.id} feat={c.feat} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="型">
        <div className="px-5 py-4">
          <TemplatesForm seriesId={t.id} initial={t.templates} tokens={t.tokens} />
        </div>
      </Card>
    </>
  );
}
