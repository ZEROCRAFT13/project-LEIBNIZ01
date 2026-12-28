import type { Metadata } from "next";
import { Suspense } from "react";
import { PhoneCamera } from "@/components/documents/phone-camera";
import { Loading } from "@/components/ui";
import { requireDocuments } from "@/lib/auth/session";

export const metadata: Metadata = { title: "スマホで撮る" };

// スマホで開いておく、撮影用のページ。PC の「書類カメラ」の合図で撮る
export default function PhoneCameraPage() {
  return (
    <main className="flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-5">
      <h1 className="text-xl font-bold">書類カメラ（スマホ）</h1>
      <Suspense fallback={<Loading />}>
        <Camera />
      </Suspense>
    </main>
  );
}

async function Camera() {
  await requireDocuments("/documents/camera");
  return <PhoneCamera />;
}
