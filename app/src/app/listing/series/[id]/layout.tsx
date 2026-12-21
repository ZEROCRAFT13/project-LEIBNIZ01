import { Suspense } from "react";
import { requireManager } from "@/lib/auth/session";
import { getLedgerSummary } from "@/lib/listing/ledger";
import { SeriesSwitch } from "../../tabs";

// シリーズの中：上にシリーズの札を並べて切り替え、その下にシリーズの中のタブ
export default function SeriesLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense fallback={null}>
        <Switch />
      </Suspense>
      {children}
    </>
  );
}

async function Switch() {
  await requireManager("/listing");
  const { series } = await getLedgerSummary();
  return <SeriesSwitch series={series.map((s) => ({ id: s.id, name: s.name, code: s.code || null, children: s.children }))} />;
}
