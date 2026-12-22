import Link from "next/link";
import { Card, Tag } from "@/components/ui";
import { yen, ymd } from "@/lib/format";
import type { MismatchRow } from "@/lib/purchase-mismatch";

const freeeTag = {
  none: { tone: "amber", text: "freee 未記帳" },
  sent: { tone: "red", text: "freee 送信を確認中" },
  registered: { tone: "gray", text: "freee 記帳済み" },
} as const;

/** メールの合計と、登録した合計がちがう仕入れ。なければ何も出さない */
export function MismatchList({ rows }: { rows: MismatchRow[] }) {
  if (rows.length === 0) return null;
  return (
    <Card title={`メールと合計がちがう仕入れ ${rows.length}件`} aside="注文日の新しい順">
      <p className="px-5 pt-4 text-sm text-stone-700">
        明細の合計で登録しています。引き落としの額と合わないことがあるので、freee に登録する前に確かめてください。行を開いて「明細と合計を直す」で直すか、直さなくてよければ「このままでよい」にすると、この一覧から外れます。
      </p>
      <ul className="pt-2">
        {rows.map((r) => (
          <li key={r.id} className="border-b border-stone-100 last:border-0">
            <Link href={`/purchases/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm hover:bg-blue-50">
              <span className="text-stone-700">{ymd(r.orderedOn)}</span>
              <span className="font-medium">{r.supplier}</span>
              <span className="font-mono text-stone-600">{r.orderNo ?? "—"}</span>
              <span>
                メール <span className="font-mono">{yen(r.mailTotal)}</span> ／ 登録 <span className="font-mono">{yen(r.total)}</span>
              </span>
              <span className="font-bold text-red-800">
                登録が {yen(Math.abs(r.total - r.mailTotal))} {r.total > r.mailTotal ? "多い" : "少ない"}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {r.auto && <Tag tone="blue">自動</Tag>}
                <Tag tone={freeeTag[r.freee].tone}>{freeeTag[r.freee].text}</Tag>
                <span className="text-xs text-stone-600">
                  入荷 {r.received}/{r.expected}点
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
