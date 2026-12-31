import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { canManage, requireInbox } from "@/lib/auth/session";
import { getLineAck, getSignatures, LINE_ACK_MAX_CHARS } from "@/lib/inbox-settings";
import { LineAckForm, SignatureForm } from "./form";
import { customerBrandName } from "@/lib/brand";

export const metadata: Metadata = { title: "受信箱の設定" };

// 受信箱の設定（仕様書 F2）：返信の署名。送るときに本文の最後に付ける（もう付いていれば付けない）。

const EXAMPLE = [
  "お問い合わせありがとうございます。担当者が確認して、このトークで返信します。",
  "",
  "製品についてのお問い合わせでしたら、次の2つを送ってください。",
  "・管理番号（本体のシールにある、ZB- から始まる番号）",
  "・症状（いつから、どのような状態か）",
].join("\n");

export default function InboxSettingsPage() {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">受信箱</h1>
      <Suspense fallback={<Loading />}>
        <InboxSettings />
      </Suspense>
    </main>
  );
}

async function InboxSettings() {
  const viewer = await requireInbox("/settings/inbox");
  const [s, ack] = await Promise.all([getSignatures(), getLineAck()]);
  return (
    <>
    <Card title="返信の署名" aside="送るときに本文の最後に付けます">
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm leading-7 text-stone-700">
          「承認して送る」を押したときに、本文の最後に付けます。本文の最後にもう同じ署名があれば、二重には付けません。空にすると付けません。
        </p>
        <SignatureForm gmail={s.gmail} amazon={s.amazon} brand={customerBrandName()} />
      </div>
    </Card>
    <Card title="LINE の自動の案内" aside="お問い合わせの始まりに1回だけ">
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm leading-7 text-stone-700">
          LINE でお問い合わせが届いたときに、ここの文をすぐに返します。返すのは、はじめてのときと、前のやり取りから24時間たっているときだけです。月の通数には数えません。空にすると、自動では何も返しません。
        </p>
        <LineAckForm value={ack} example={EXAMPLE} max={LINE_ACK_MAX_CHARS} canEdit={canManage(viewer)} />
      </div>
    </Card>
    </>
  );
}
