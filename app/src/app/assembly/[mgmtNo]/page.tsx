import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ScanConsole } from "@/components/assembly/scan-console";
import { UnitNotes } from "@/components/assembly/unit-notes";
import { Loading } from "@/components/ui";
import { getAssembly, type AssemblySlot } from "@/lib/assembly";
import { label, unitStatusLabel } from "@/lib/labels";
import { canInspect, requireAssembler } from "@/lib/auth/session";
import { getReworkRequest } from "@/lib/inspection";
import { ymdHm } from "@/lib/format";

export const metadata: Metadata = { title: "組立 | ZERO-BIT" };

export default function AssemblyUnitPage({ params, searchParams }: PageProps<"/assembly/[mgmtNo]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-5">
      <Link href="/assembly" className="text-sm text-blue-800 hover:underline">
        ← 組立のトップ
      </Link>
      <Suspense fallback={<Loading />}>
        <AssemblyUnit params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function AssemblyUnit({
  params,
  searchParams,
}: {
  params: PageProps<"/assembly/[mgmtNo]">["params"];
  searchParams: PageProps<"/assembly/[mgmtNo]">["searchParams"];
}) {
  const [{ mgmtNo }, { new: isNew }] = await Promise.all([params, searchParams]);
  const viewer = await requireAssembler(`/assembly/${mgmtNo}`);
  // 個体トレース（注文番号などが出る）は、組立端末のPINでは開けない
  const canTrace = viewer.kind === "user";
  const [view, rework] = await Promise.all([
    getAssembly(decodeURIComponent(mgmtNo)),
    getReworkRequest(decodeURIComponent(mgmtNo)),
  ]);
  if (!view) notFound();
  const inspectable = canInspect(viewer) && view.assembledById !== viewer.user.id;

  const percent = view.total > 0 ? Math.round((view.filled / view.total) * 100) : 0;

  return (
    <>
      <header className="flex flex-col gap-2 rounded-lg bg-stone-900 px-4 py-4 text-white">
        <div className="flex justify-between gap-2 text-xs text-stone-300">
          <span>{label(unitStatusLabel, view.status)}</span>
          <span>{viewer.user.name} さんが作業中</span>
        </div>
        <p className="font-mono text-3xl font-medium tracking-wide">{view.mgmtNo}</p>
        <p className="text-sm text-stone-300">
          <span className="font-mono">{view.sku.code}</span>　{view.sku.name}
        </p>
        <div className="flex items-center gap-3">
          <div
            className="h-2 flex-1 overflow-hidden rounded bg-stone-700"
            role="progressbar"
            aria-valuenow={view.filled}
            aria-valuemin={0}
            aria-valuemax={view.total}
            aria-label="取り付けた部品の数"
          >
            <div className="h-2 bg-blue-400" style={{ width: `${percent}%` }} />
          </div>
          <span className="font-mono text-sm">
            {view.filled} / {view.total}
          </span>
        </div>
      </header>

      {isNew === "1" && view.filled === 0 && (
        <p className="rounded-md bg-blue-100 px-4 py-3 text-sm text-blue-950">
          管理番号 <span className="font-mono font-bold">{view.mgmtNo}</span> を発行しました。
          この番号のシールを本体と箱に貼ってから、部品を読んでください。シールは事務所の PC の
          <Link href={`/labels/print?u=${view.mgmtNo}&copies=2`} className="mx-1 font-bold underline">
            シールの印刷
          </Link>
          で刷れます（「シールの一覧」にも出ます）。
        </p>
      )}

      {rework && view.canScan && (
        <p role="alert" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
          <span className="font-bold">検品で組立に戻されました</span>（{rework.by}・{ymdHm(rework.at)}）：{rework.note}
          <br />
          部品を替えるときは「最後に付けた部品を外す」で外してから、新しい部品を読んでください。組立を完了すると、検品は①からやり直しです。
        </p>
      )}

      {view.canScan ? (
        <ScanConsole mgmtNo={view.mgmtNo} complete={view.nextSlot === null} packing={view.sku.kind === "parts"} />
      ) : view.status === "inspecting" ? (
        <div role="status" className="flex flex-col gap-2 rounded-md bg-green-100 px-4 py-4 text-green-950">
          <p className="text-lg font-bold">✓ 組立が完了しました。検品に回してください。</p>
          <p className="text-sm">
            部品の付け外しは、ここではもうできません。
            {canTrace && (
              <Link href={`/trace/${view.mgmtNo}`} className="ml-1 font-bold underline">
                個体の履歴を見る
              </Link>
            )}
          </p>
          {inspectable && (
            <Link
              href={`/inspection/${view.mgmtNo}`}
              className="mt-1 flex h-12 items-center justify-center rounded-md border-2 border-green-700 bg-white font-bold text-green-800"
            >
              この個体を検品する
            </Link>
          )}
          <Link
            href="/assembly"
            className="mt-1 flex h-12 items-center justify-center rounded-md bg-green-700 font-bold text-white"
          >
            次の1台へ
          </Link>
        </div>
      ) : view.sku.kind === "parts" && view.status === "ready" ? (
        <div role="status" className="flex flex-col gap-2 rounded-md bg-green-100 px-4 py-4 text-green-950">
          <p className="text-lg font-bold">✓ 梱包が完了しました。管理番号のシールを貼って、出荷待ちの棚へ置いてください。</p>
          <Link href="/assembly" className="mt-1 flex h-12 items-center justify-center rounded-md bg-green-700 font-bold text-white">
            次へ
          </Link>
        </div>
      ) : (
        <p className="rounded-md bg-stone-200 px-4 py-3 text-stone-900">
          この個体は「{label(unitStatusLabel, view.status)}」です。組立画面では部品を付け外しできません。
          {canTrace && (
            <Link href={`/trace/${view.mgmtNo}`} className="ml-1 font-bold underline">
              個体の履歴を見る
            </Link>
          )}
        </p>
      )}

      <ul aria-label="使う部品" className="flex flex-col gap-2">
        {view.slots.map((s) => (
          <SlotRow key={s.slot} slot={s} isNext={view.canScan && s.slot === view.nextSlot} />
        ))}
      </ul>

      <UnitNotes
        mgmtNo={view.mgmtNo}
        notes={view.notes.map(({ id, note, by }) => ({ id, note, by }))}
        editable={view.canScan}
      />
    </>
  );
}

function SlotRow({ slot, isNext }: { slot: AssemblySlot; isNext: boolean }) {
  return (
    <li
      className={`flex items-start gap-3 rounded-lg border bg-white px-4 py-3 ${
        isNext ? "border-2 border-blue-700" : slot.done ? "border-stone-200 bg-stone-50" : "border-stone-300"
      }`}
    >
      <span
        aria-hidden="true"
        className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
          slot.done || (!slot.required && slot.installed.length > 0) ? "bg-blue-700 text-white" : "bg-stone-200 text-stone-700"
        }`}
      >
        {slot.done || (!slot.required && slot.installed.length > 0) ? "✓" : slot.required ? "" : "－"}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center justify-between gap-2">
          <span className="font-bold">
            {slot.label}
            {!slot.required && (
              <span className="ml-2 rounded bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700">
                付けなくてもよい{slot.qty > 1 ? `・${slot.qty}個まで` : ""}
              </span>
            )}
          </span>
          {isNext && <span className="text-sm font-bold text-blue-800">次はこれ</span>}
          {slot.done && <span className="sr-only">取り付け済み</span>}
        </span>
        {slot.installed.length > 0 ? (
          slot.installed.map((p, i) => (
            <span key={i} className="text-sm text-stone-700">
              {p.name}
              {p.serialNo && <span className="ml-2 font-mono text-xs text-stone-500">{p.serialNo}</span>}
            </span>
          ))
        ) : (
          <span className="text-sm text-stone-600">使える部品：{slot.options.join(" / ")}</span>
        )}
      </div>
    </li>
  );
}
