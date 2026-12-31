"use client";

import { useEffect, useState, useTransition } from "react";
import { Card, Tag } from "@/components/ui";
import { label, partCategoryLabel } from "@/lib/labels";
import type { ProductDetail } from "@/lib/product-page";
import { parseProductSerial, serialFromHash } from "@/lib/product-page-calc";
import { inquiryAction, lookUpProduct, statusAction, type CustomerView, type Me } from "./actions";
import { InquiryCard } from "./inquiry";
import { RegisterCard } from "./register";
import { RepairCard } from "./repair";

const NOT_FOUND = "製品シリアルが合いません。本体のシールの「S/N」の12文字を確かめて、もう一度入れてください。";

/** 製品シリアルが分かったら中身を出す。本体の QR から来たときは、URL の # の後ろから読む */
export function ProductDetailView({ mgmtNo, oldLabel }: { mgmtNo: string; oldLabel: boolean }) {
  const [serial, setSerial] = useState("");
  const [detail, setDetail] = useState<CustomerView | null>(null);
  const [me, setMe] = useState<Me>(null);
  const [asked, setAsked] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const look = (s: string | null) =>
    start(async () => {
      if (!s) return setError(NOT_FOUND);
      try {
        const d = await lookUpProduct(mgmtNo, s);
        setDetail(d);
        setShown(s);
        setError(d ? "" : NOT_FOUND);
      } catch {
        setError("読み込めませんでした。通信を確かめて、もう一度お試しください。");
      }
    });

  /** 登録した本人なら、製品シリアルを入れなくても中身を出す */
  const mine = () =>
    start(async () => {
      try {
        setDetail(await lookUpProduct(mgmtNo, null));
        if (oldLabel) setMe(await statusAction(mgmtNo, null));
        setAsked(((await inquiryAction(mgmtNo, null)) ?? []).length > 0); // お知らせのメールから開いた方に、返信を見せる
      } catch {
        // 出せないだけなので、製品シリアルの入力欄のままにする
      }
    });

  useEffect(() => {
    const s = serialFromHash(window.location.hash);
    if (s) look(s);
    else mine();
    // 開いたときに1回だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (detail) {
    return (
      <>
        <p className="break-words text-xl font-bold">{detail.name}</p>
        {detail.registration && <RegisterCard key={detail.me ? "in" : "out"} mode="order" mgmtNo={mgmtNo} serial={shown} view={detail.registration} me={detail.me} reload={() => look(shown)} />}
        <Detail d={detail} />
        {(detail.open || detail.me) && <RepairCard key={detail.me ? "repair-in" : "repair-out"} mgmtNo={mgmtNo} serial={shown} signedIn={detail.me !== null} reload={() => look(shown)} />}
        {(detail.open || detail.me) && <InquiryCard mgmtNo={mgmtNo} serial={shown} signedIn={detail.me !== null} reload={() => look(shown)} />}
        {detail.open && detail.registered && !detail.me?.mine && (
          <details>
            <summary className="cursor-pointer text-sm text-blue-800 underline">この製品を譲り受けた方・中古で買った方</summary>
            <div className="mt-3">
              <RegisterCard key={detail.me ? "in" : "out"} mode="transfer" mgmtNo={mgmtNo} serial={shown} view={null} me={detail.me} reload={() => look(shown)} />
            </div>
          </details>
        )}
      </>
    );
  }
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          look(parseProductSerial(serial));
        }}
        className="flex flex-col gap-3"
      >
        <label className="flex flex-col gap-1.5">
          <span className="font-bold">製品シリアル</span>
          <span className="text-sm leading-6 text-stone-600">本体のシールの「S/N」の横にある12文字です。入れると、機種名・搭載パーツと保証の期限が見られます。</span>
          <input
            value={serial}
            onChange={(e) => setSerial(e.target.value)}
            maxLength={40}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="XXXX-XXXX-XXXX"
            className="min-h-12 rounded-md border border-[#cfcfc8] bg-white px-3 font-mono text-lg"
          />
        </label>
        <button type="submit" disabled={pending} className="inline-flex min-h-12 items-center justify-center rounded-md border border-blue-800 bg-blue-800 px-4 font-medium text-white disabled:opacity-60">
          {pending ? "読み込んでいます…" : "見る"}
        </button>
        {error && (
          <p role="alert" className="text-sm leading-6 text-[#8a1c12]">
            {error}
          </p>
        )}
      </form>
      {oldLabel && (
        <details>
          <summary className="cursor-pointer text-sm text-blue-800 underline">シールに「S/N」がない方の製品登録</summary>
          <div className="mt-3">
            <RegisterCard key={me ? "in" : "out"} mode="old_label" mgmtNo={mgmtNo} serial={null} view={null} me={me} reload={mine} />
          </div>
        </details>
      )}
      {(oldLabel || asked) && <RepairCard key={me !== null || asked ? "repair-in" : "repair-out"} mgmtNo={mgmtNo} serial={null} signedIn={me !== null || asked} reload={mine} />}
      {(oldLabel || asked) && <InquiryCard mgmtNo={mgmtNo} serial={null} signedIn={me !== null || asked} reload={mine} />}
    </>
  );
}

function Detail({ d }: { d: ProductDetail }) {
  const w = d.warranty;
  return (
    <>
      <Card title="保証" aside={d.registered ? <Tag tone="green">製品登録済み</Tag> : undefined}>
        <div className="px-5 py-4 leading-7">
          {w.state === "active" && (
            <>
              <p className="text-2xl font-bold">{w.daysLeft === 0 ? "今日まで" : `残り ${w.daysLeft.toLocaleString("ja-JP")}日`}</p>
              <p className="text-sm text-stone-600">{w.end} まで</p>
            </>
          )}
          {w.state === "expired" && <p>保証の期間は {w.end} に終わりました。</p>}
          {w.state === "needs_order" && <p>保証は、お客様への発送日から1年です。残り日数は、製品登録で注文番号を入れると分かるようになります。</p>}
          {w.state === "before_shipping" && <p>保証は、お客様への発送日から始まります。</p>}
        </div>
      </Card>
      <Card title="搭載パーツ">
        {d.parts.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">パーツの記録がありません。</p>
        ) : (
          <dl className="divide-y divide-stone-200 px-5">
            {d.parts.map((p) => (
              <div key={`${p.category}-${p.maker}-${p.modelNo}`} className="py-3">
                <dt className="text-xs text-stone-500">{label(partCategoryLabel, p.category)}</dt>
                <dd className="m-0 break-words">
                  {p.maker} {p.name}
                  {p.qty > 1 && ` × ${p.qty}`}
                  <span className="block break-all font-mono text-xs text-stone-500">{p.modelNo}</span>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Card>
    </>
  );
}
