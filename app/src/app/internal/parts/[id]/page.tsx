import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DisposeForm, InternalButton, MoveForm } from "@/components/internal/internal-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { todayJst, yen, ymd, ymdHm } from "@/lib/format";
import { SPARE_STALE_DAYS, getInternalPart, listInternalAssets } from "@/lib/internal-parts";

export const metadata: Metadata = { title: "自社用の部品 | ZERO-BIT" };

export default function InternalPartPage({ params }: PageProps<"/internal/parts/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/internal" className="text-sm text-blue-800 hover:underline">
        ← 自社用の部品と機器
      </Link>
      <Suspense fallback={<Loading />}>
        <Part params={params} />
      </Suspense>
    </main>
  );
}

async function Part({ params }: { params: PageProps<"/internal/parts/[id]">["params"] }) {
  const { id } = await params;
  await requireManager(`/internal/parts/${encodeURIComponent(id)}`);
  const part = /^\d{1,15}$/.test(id) ? await getInternalPart(Number(id)) : null;
  if (!part) notFound();
  const active = part.disposedOn === null && part.returnedAt === null;
  const assets = (await listInternalAssets()).filter((a) => !a.retired).map((a) => ({ id: a.id, name: a.name }));
  const today = todayJst();

  return (
    <>
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{part.name}</h1>
          {part.returnedAt ? (
            <Tag tone="gray">在庫に戻した</Tag>
          ) : part.disposedOn ? (
            <Tag tone="gray">{part.disposalKind === "scrapped" ? "廃棄" : "売却"}</Tag>
          ) : part.assetId ? (
            <Tag tone="blue">{part.asset}に付いている</Tag>
          ) : (
            <Tag tone="amber">予備（{part.location}）</Tag>
          )}
          {part.condition === "broken" && <Tag tone="red">故障</Tag>}
        </div>
        <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          <dt className="text-stone-600">型番・シリアル</dt>
          <dd className="font-mono">
            {part.modelNo}　{part.serialNo ?? "—"}
          </dd>
          <dt className="text-stone-600">用途</dt>
          <dd>{part.purpose}</dd>
          <dt className="text-stone-600">払い出し</dt>
          <dd>
            {ymd(part.issuedOn)}・原価 {yen(part.cost)}（経費：{part.category}）
          </dd>
          <dt className="text-stone-600">最後に動かした</dt>
          <dd>{ymdHm(part.movedAt)}</dd>
          {part.disposedOn && (
            <>
              <dt className="text-stone-600">{part.disposalKind === "scrapped" ? "廃棄" : "売却"}</dt>
              <dd>
                {ymd(part.disposedOn)}・{part.disposalReason}
              </dd>
            </>
          )}
        </dl>
      </header>

      {active && (
        <>
          <Card title="付け替える">
            <div className="px-5 py-4">
              <MoveForm id={part.id} assets={assets} current={part.assetId ? String(part.assetId) : "spare"} />
            </div>
          </Card>
          <Card title="状態">
            <div className="flex flex-col gap-4 px-5 py-4">
              {part.assetId === null && (
                <div className="flex flex-col gap-2 border-b border-stone-100 pb-4">
                  <p className="text-sm text-stone-600">
                    予備のまま {part.idleDays}日動いていません（{SPARE_STALE_DAYS}日たつと ToDo で知らせます）。まだ持っておくなら押してください。
                  </p>
                  <InternalButton id={part.id} op="review">
                    まだ予備として持つ
                  </InternalButton>
                </div>
              )}
              <InternalButton id={part.id} op={part.condition === "broken" ? "ok" : "broken"}>
                {part.condition === "broken" ? "使える状態に戻す" : "故障にする"}
              </InternalButton>
              <div className="border-t border-stone-100 pt-4">
                <p className="mb-2 text-sm text-stone-600">捨てた・売った・譲ったときは、理由を残します。</p>
                <DisposeForm id={part.id} today={today} />
              </div>
              <div className="border-t border-stone-100 pt-4">
                <p className="mb-2 text-sm text-stone-600">まちがえて払い出したときは、販売用の在庫に戻せます（経費からも外れます）。</p>
                <InternalButton id={part.id} op="return">
                  在庫に戻す
                </InternalButton>
              </div>
            </div>
          </Card>
        </>
      )}
    </>
  );
}
