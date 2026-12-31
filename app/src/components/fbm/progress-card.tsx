import Link from "next/link";
import { AllocateForms, ReleaseButton } from "@/components/fbm/allocation-forms";
import { Card, Tag } from "@/components/ui";
import { allocatableUnits, orderProgress } from "@/lib/allocations";
import { ymdHm } from "@/lib/format";
import { label, unitStatusLabel } from "@/lib/labels";
import { stageLabel } from "@/lib/progress-calc";

/** 注文の1台ずつの進み具合と、引き当て（直販・Amazon の自社出荷。呼ぶ側で requireManager を先に通す） */
export async function ProgressCard({ orderId, open, aside }: { orderId: number; open: boolean; aside?: string }) {
  const units = await orderProgress(orderId);
  const need = open && units.some((u) => u.mgmtNo === null);
  const free = need ? await allocatableUnits(orderId) : [];
  return (
    <Card title="進み具合と引き当て" aside={aside}>
      <ul>
        {units.map((u, i) => (
          <li key={u.mgmtNo ?? `none-${i}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-stone-100 px-5 py-3 text-sm last:border-0">
            <span className="text-stone-600">{i + 1}台目</span>
            <Tag tone={u.stage === "confirmed" ? "amber" : u.stage === "shipped" ? "green" : "blue"}>{u.stage === "confirmed" ? "引き当てがまだ" : stageLabel[u.stage]}</Tag>
            {u.mgmtNo && (
              <Link href={`/trace/${u.mgmtNo}`} className="font-mono font-medium text-blue-800 hover:underline">
                {u.mgmtNo}
              </Link>
            )}
            {u.unitStatus && u.stage !== "shipped" && <span className="text-stone-600">今の状態：{label(unitStatusLabel, u.unitStatus)}</span>}
            {u.confirmedAt && <Tag tone="green">お客様がシリアルを確認 {ymdHm(u.confirmedAt)}</Tag>}
            {u.held > 0 && <span className="text-stone-600">確保した部品 {u.held}点</span>}
            {open && u.allocated && u.mgmtNo && (
              <span className="ml-auto">
                <ReleaseButton orderId={orderId} mgmtNo={u.mgmtNo} />
              </span>
            )}
          </li>
        ))}
      </ul>
      {need && (
        <div className="border-t border-stone-200 p-5">
          <AllocateForms orderId={orderId} units={free.map((f) => ({ mgmtNo: f.mgmtNo, label: label(unitStatusLabel, f.status) }))} />
        </div>
      )}
    </Card>
  );
}
