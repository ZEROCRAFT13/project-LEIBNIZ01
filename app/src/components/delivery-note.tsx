import Link from "next/link";
import type { ReactNode } from "react";
import { customerBrandName } from "@/lib/brand";
import type { CompanyProfile } from "@/lib/company-calc";
import type { DeliveryLine } from "@/lib/delivery-note-calc";
import { yen } from "@/lib/format";
import "@/components/customer-paper.css";

// PC に同梱する納品書（A4 縦1枚）。金額は、渡されたとき（自社出荷）だけ載せる。

const pageCss = `
@page { size: A4 portrait; margin: 14mm 14mm; }
@media print {
  html, body { background: #fff !important; margin: 0 !important; }
  .doc { border: 0 !important; padding: 0 !important; box-shadow: none !important; }
}
`;

export function DeliveryNoteMain({ children }: { children: ReactNode }) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8 print:m-0 print:block print:max-w-none print:p-0">
      <style>{pageCss}</style>
      {children}
    </main>
  );
}

/** 紙には出ない、上の案内（戻るリンク・刷り方・刷れない理由） */
export function DeliveryNoteGuide({ back, refused, company }: { back: { href: string; label: string }; refused: string | null; company: CompanyProfile | null }) {
  return (
    <div className="flex flex-col gap-3 print:hidden">
      <Link href={back.href} className="text-sm text-blue-800 hover:underline">
        ← {back.label}
      </Link>
      {refused && (
        <p role="alert" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
          {refused}
        </p>
      )}
      {!refused && !company && (
        <p role="alert" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
          自社の情報（名前・住所など）がまだ入っていません。設定 →「自社の情報」で入れてから刷ってください。
        </p>
      )}
      {!refused && (
        <p className="text-sm text-stone-700">ブラウザの印刷（Ctrl＋P／⌘＋P）で、用紙は A4・倍率は 100% にして刷り、箱に入れてください。</p>
      )}
    </div>
  );
}

export function DeliveryNoteSheet({
  company,
  facts,
  lines,
  total,
  notes,
}: {
  company: CompanyProfile | null;
  /** 右上に出す「注文番号」など */
  facts: { label: string; value: string }[];
  lines: (Omit<DeliveryLine, "unitPrice" | "amount"> & Partial<Pick<DeliveryLine, "unitPrice" | "amount">>)[];
  /** 商品の合計（税込）。null なら金額の欄を出さない */
  total: number | null;
  notes: string[];
}) {
  const priced = total !== null;
  const brand = customerBrandName();
  return (
    <article className="doc customer-paper mx-auto w-full max-w-[182mm] border border-stone-300 bg-white p-8 text-[10.5pt] leading-relaxed text-black shadow-sm">
      <p className="text-center text-[11pt] font-bold">{brand}</p>
      <h1 className="mb-6 text-center text-2xl font-bold tracking-[0.5em]">納品書</h1>

      <div className="flex items-start justify-between gap-6">
        <div>
          <p>
            このたびは {brand} のパソコンをお買い上げいただき、
            <br />
            ありがとうございます。下記のとおり納品いたします。
          </p>
          {facts.length > 0 && (
            <dl className="mt-4 grid grid-cols-[24mm_1fr] gap-y-1">
              {facts.map((f) => (
                <div key={f.label} className="contents">
                  <dt>{f.label}</dt>
                  <dd className="font-mono">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        {company && (
          <div className="flex min-w-[55mm] flex-col text-right text-[9.5pt]">
            <p className="text-[11pt] font-bold">{company.name}</p>
            {company.postalCode && <p>〒{company.postalCode}</p>}
            {company.address && <p>{company.address}</p>}
            {company.phone && <p>TEL {company.phone}</p>}
            {company.email && <p>{company.email}</p>}
          </div>
        )}
      </div>

      <table className="mt-6 w-full border-collapse text-[9.5pt]">
        <thead>
          <tr className="border-y border-black">
            <th className="py-1 pr-2 text-left font-bold">商品名</th>
            <th className="w-14 py-1 text-right font-bold">数量</th>
            {priced && <th className="w-28 py-1 text-right font-bold">単価（税込）</th>}
            {priced && <th className="w-28 py-1 text-right font-bold">金額（税込）</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} className="border-b border-stone-300 align-top">
              <td className="py-2 pr-2">
                {l.name}
                <span className="block text-[8.5pt] text-stone-700">管理番号：{l.mgmtNos.join("、")}</span>
              </td>
              <td className="py-2 text-right font-mono">{l.qty}</td>
              {priced && <td className="py-2 text-right font-mono">{yen(l.unitPrice)}</td>}
              {priced && <td className="py-2 text-right font-mono">{yen(l.amount)}</td>}
            </tr>
          ))}
        </tbody>
        {priced && (
          <tfoot>
            <tr className="border-b border-black text-[11pt] font-bold">
              <td colSpan={3} className="py-2 pr-2 text-right">
                商品の合計（税込）
              </td>
              <td className="py-2 text-right font-mono">{yen(total)}</td>
            </tr>
          </tfoot>
        )}
      </table>

      <ul className="mt-6 flex flex-col gap-1 text-[8.5pt] text-stone-700">
        {notes.map((n) => (
          <li key={n}>・{n}</li>
        ))}
      </ul>
    </article>
  );
}
