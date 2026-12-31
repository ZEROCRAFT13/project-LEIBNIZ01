import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { LabelControls } from "@/components/label-controls";
import { Loading } from "@/components/ui";
import { requireAssembler } from "@/lib/auth/session";
import { LABEL_LENGTH_MM, LABEL_SETS, TAPES, formatProductSerial, isPlaceholderUrl, labelUrl, parseLabelRequest, qrSizeMm } from "@/lib/label-calc";
import { getLabelUnits, qrModules, qrSvg } from "@/lib/label-print";
import { customerBrandName } from "@/lib/brand";

export const metadata: Metadata = { title: "シールを印刷" };

// 1枚＝1ページ。PT-P700 のテープの幅に合わせた大きさ。
// ドライバーの用紙は、指定より少し小さい（端数や余白の分）ことがある。シールの高さを決め打ちにすると、あふれて
// 1枚ごとに白いページが出るので、実際の用紙の高さ（100vh）より少し低くして、その中央に置く。
// 幅も用紙に合わせる（はみ出すと、ブラウザが全体を縮め、QR のマスがそろわなくなる）。
// ページは「シールとシールの間」でだけ分け、画面の枠の高さ（min-height）も消す（最後に白いページを出さない）
const pageCss = (tapeMm: number) => `
@page { size: ${LABEL_LENGTH_MM}mm ${tapeMm}mm; margin: 0; }
@media print {
  html, body, body > div, body > div > div { background: #fff !important; margin: 0 !important; height: auto !important; min-height: 0 !important; display: block !important; }
  .label-sheet { zoom: 1 !important; display: block !important; }
  .label { border: 0 !important; height: calc(100vh - 0.5mm) !important; padding-block: 0 !important; max-width: 100%; break-inside: avoid; }
  .label + .label { break-before: page; }
}
@media screen { .label-sheet { zoom: 1.6; } }
`;

export default function PrintLabelsPage({ searchParams }: PageProps<"/labels/print">) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8 print:m-0 print:block print:max-w-none print:p-0">
      <Suspense fallback={<Loading />}>
        <Labels searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Labels({ searchParams }: { searchParams: PageProps<"/labels/print">["searchParams"] }) {
  const [, sp] = await Promise.all([requireAssembler("/labels"), searchParams]);
  const { mgmtNos, set, tape: width } = parseLabelRequest(sp);
  const tape = TAPES[width];
  const other = width === 24 ? 18 : 24;
  const units = await getLabelUnits(mgmtNos);
  const publicUrl = process.env.ZB_PUBLIC_URL;
  const labels = await Promise.all(
    units.flatMap((u) =>
      LABEL_SETS[set].map(async (kind) => {
        const serial = kind === "body" ? u.productSerial : undefined;
        const url = labelUrl(publicUrl, u.mgmtNo, serial);
        return { ...u, kind, serial, svg: await qrSvg(url), qrMm: qrSizeMm(width, qrModules(url)) };
      }),
    ),
  );

  return (
    <>
      <style>{pageCss(tape.tape)}</style>
      <div className="flex flex-col gap-3 print:hidden">
        <h1 className="text-2xl font-bold">シールを印刷</h1>
        {isPlaceholderUrl(publicUrl) && (
          <p role="alert" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
            QR の中の URL が仮（{labelUrl(publicUrl, "ZB-…")}）です。お客様に渡す本物のシールを刷る前に、製品登録のページの URL
            を決めて <span className="font-mono">ZB_PUBLIC_URL</span> に入れてください。試し刷りはこのままで大丈夫です。
          </p>
        )}
        {labels.length === 0 && (
          <p className="rounded-md bg-red-100 px-4 py-3 text-red-900">刷る管理番号が選ばれていません。シールの一覧から選んでください。</p>
        )}
        {labels.length > 0 && <LabelControls mgmtNos={units.map((u) => u.mgmtNo)} count={labels.length} canMark={set !== "box"} />}
        {labels.length > 0 && (
          <p className="text-sm">
            <b>{width}mm のテープ</b>用です（用紙は幅 {width}mm・長さ {LABEL_LENGTH_MM}mm）。
            <Link
              href={{ pathname: "/labels/print", query: { u: units.map((u) => u.mgmtNo), set, tape: other } }}
              className="ml-2 text-blue-800 underline"
            >
              {other}mm のテープに変える
            </Link>
          </p>
        )}
        <details className="text-sm text-stone-700">
          <summary className="cursor-pointer font-medium">PT-P700 で刷るときの設定</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>PT-P700 を事務所の PC に USB でつなぎ、{width}mm のテープを入れる</li>
            <li>印刷の画面でプリンターに PT-P700 を選び、余白は「なし」、倍率は「100%（実際のサイズ）」にする</li>
            <li>
              Windows の「設定 → Bluetooth とデバイス → プリンターとスキャナー → Brother PT-P700 → 印刷設定」で、用紙サイズを {width}mm、長さを{" "}
              {LABEL_LENGTH_MM}mm にして「適用」を押す（テープの幅を変えたときも、ここを変える）
            </li>
            <li>「本体のカセットがアプリケーションで選んだものと一致しません」と出たら、その用紙サイズがテープとちがっている。「キャンセル」で閉じて直し、この画面を開き直してから刷る</li>
            <li>シールがテープ2本に割れて出るときは、用紙サイズが「{width}mm×2」になっている。「×2」の付かない {width}mm を選び直す</li>
            <li>はじめは1枚だけ刷って、QR がスマホや読み取り機で読めるか確かめる</li>
          </ul>
        </details>
        <p className="text-sm text-stone-700">「箱用」と書いてあるものは箱に、「S/N」のあるものは本体に貼ります。</p>
        <p className="text-xs text-stone-500">下は実物より大きく表示しています（印刷は実物の大きさ）。</p>
      </div>

      <div className="label-sheet flex flex-col items-start gap-2">
        {labels.map((l) => (
          <div
            key={`${l.mgmtNo}-${l.kind}`}
            className="label border border-dashed border-stone-400"
            style={{
              width: `${LABEL_LENGTH_MM}mm`,
              height: `${tape.tape}mm`,
              padding: `${(tape.tape - tape.printable) / 2}mm 2mm`,
              boxSizing: "border-box",
              display: "flex",
              alignItems: "center",
              gap: "2.5mm",
              background: "#fff",
              color: "#000",
              overflow: "hidden",
            }}
          >
            <div
              aria-label={`${l.mgmtNo} の QR（${l.serial ? "本体用" : "箱用"}）`}
              role="img"
              style={{ width: `${l.qrMm}mm`, height: `${l.qrMm}mm`, flex: "none" }}
              // QR は qrcode が作った SVG（中身は labelUrl の URL だけ）
              dangerouslySetInnerHTML={{ __html: l.svg.replace("<svg ", '<svg width="100%" height="100%" ') }}
            />
            <div style={{ display: "flex", flexDirection: "column", gap: "1mm", minWidth: 0 }}>
              <span
                style={{ fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontSize: "4.6mm", fontWeight: 700, lineHeight: 1 }}
              >
                {l.mgmtNo}
              </span>
              {l.serial && (
                <span style={{ fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontSize: "3.2mm", fontWeight: 700, lineHeight: 1 }}>
                  S/N {formatProductSerial(l.serial)}
                </span>
              )}
              <span style={{ fontSize: "2.4mm", lineHeight: 1.1 }}>
                {customerBrandName()}・{l.skuCode}
                {!l.serial && "・箱用"}
              </span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
