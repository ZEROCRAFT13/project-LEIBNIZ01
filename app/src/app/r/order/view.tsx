"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Card, Loading } from "@/components/ui";
import { ymd, ymdHm } from "@/lib/format";
import { carrierLabel } from "@/lib/labels";
import { stageNote, trackingPage, type OrderView } from "@/lib/order-page-calc";
import { stageLabel, STAGES, type Stage } from "@/lib/progress-calc";
import { orderAction, type OrderPage } from "./actions";
import { OrderInquiryCard } from "./inquiry";
import { SerialCard } from "./serial";

const subscribe = (f: () => void) => {
  window.addEventListener("hashchange", f);
  return () => window.removeEventListener("hashchange", f);
};
const readKey = () => new URLSearchParams(window.location.hash.slice(1)).get("k") ?? "";

export function OrderPageView() {
  const key = useSyncExternalStore(subscribe, readKey, () => null);
  return key === null ? <Loading /> : <Order key={key} token={key} />;
}

function Order({ token }: { token: string }) {
  const [view, setView] = useState<OrderPage | "missing" | "failed" | null>(null);
  const load = useCallback(
    () =>
      orderAction(token).then(
        (v) => setView(v ?? "missing"),
        () => setView("failed"),
      ),
    [token],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (view === null) return <Loading />;
  if (view === "failed") return <p role="alert">読み込めませんでした。通信を確かめて、ページを開き直してください。</p>;
  if (view === "missing")
    return (
      <p className="leading-7">
        このリンクでは、ご注文を開けませんでした。注文確定メールのリンクを、もう一度押してください。新しいメールが届いているときは、新しいほうのリンクをお使いください。
      </p>
    );
  return (
    <>
      <p className="text-sm leading-6 text-stone-700">
        ご注文番号 <span className="font-mono font-medium">{view.orderNo}</span>
        <br />
        ご注文日 {ymd(new Date(view.orderedAt))}
        {view.shipBy && (
          <>
            <br />
            発送予定日 {view.shipBy}
          </>
        )}
      </p>
      {view.notice && (
        <section aria-label="お知らせ" className="flex flex-col gap-1 rounded-lg border-2 border-[#d97706] bg-[#fff7ed] px-4 py-3 leading-7">
          <h2 className="font-bold">ご注文についてのお知らせ</h2>
          <p className="whitespace-pre-line break-words">{view.notice.body}</p>
          <p className="text-xs text-stone-600">{ymdHm(new Date(view.notice.at))}</p>
        </section>
      )}
      {view.closed ? (
        <p className="rounded-md bg-stone-200 px-4 py-3 leading-7">{view.closed === "cancelled" ? "このご注文は、取り消されています。" : "このご注文は、返品として扱っています。"}</p>
      ) : (
        view.units.map((u, i) => (
          <Card key={i} title={view.units.length > 1 ? `${u.name}（${i + 1}台目）` : u.name}>
            <div className="flex flex-col gap-4 px-5 py-4">
              <Steps stage={u.stage} />
              {u.stage === "shipped" && <Shipping view={view} trackingNo={u.trackingNo} />}
            </div>
          </Card>
        ))
      )}
      {!view.closed && view.shippedAt && <SerialCard token={token} left={view.units.filter((u) => !u.confirmed).length} reload={load} />}
      {view.inquiry && <OrderInquiryCard token={token} inquiry={view.inquiry} reload={load} />}
    </>
  );
}

function Steps({ stage }: { stage: Stage }) {
  const now = STAGES.indexOf(stage);
  return (
    <ol className="flex flex-col gap-3">
      {STAGES.map((s, i) => {
        const done = i < now || stage === "shipped";
        const current = i === now;
        return (
          <li key={s} aria-current={current ? "step" : undefined} className="flex gap-3">
            <span
              aria-hidden
              className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                done ? "bg-[#1b5129] text-white" : current ? "bg-blue-800 text-white" : "border border-stone-400 text-stone-500"
              }`}
            >
              {done ? "✓" : i + 1}
            </span>
            <span className="flex flex-col gap-0.5">
              <span className={current ? "font-bold" : done ? "" : "text-stone-500"}>
                {stageLabel[s]}
                <span className="sr-only">{done ? "（済み）" : current ? "（いまここ）" : "（これから）"}</span>
              </span>
              {current && <span className="text-sm leading-6 text-stone-700">{stageNote[s]}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Shipping({ view, trackingNo }: { view: OrderView; trackingNo: string | null }) {
  const url = view.carrier ? trackingPage[view.carrier] : undefined;
  return (
    <div className="flex flex-col gap-1 rounded-md bg-[#eef2fd] px-4 py-3 text-sm leading-7">
      {view.shippedAt && <p>発送日時：{ymdHm(new Date(view.shippedAt))}</p>}
      {view.carrier && view.carrier !== "other" && <p>運送会社：{carrierLabel[view.carrier]}</p>}
      {trackingNo && (
        <p>
          追跡番号：<span className="break-all font-mono text-base font-medium">{trackingNo}</span>
        </p>
      )}
      {url && trackingNo && (
        <a href={url} target="_blank" rel="noreferrer" className="text-blue-800 underline">
          {carrierLabel[view.carrier!]}の追跡ページを開く
        </a>
      )}
    </div>
  );
}
