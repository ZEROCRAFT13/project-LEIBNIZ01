"use client";

import { useEffect, useState } from "react";

// 高画質で撮るときの、スマホの側の準備の案内。QR をスマホのカメラで読むと、撮影用のページが開く
export function PhoneGuide() {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let closed = false;
    void import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(`${location.origin}/documents/camera`, { margin: 1, width: 224 }))
      .then((url) => !closed && setQr(url))
      .catch(() => {}); // QR が出なくても、書類の画面のリンクから開ける
    return () => {
      closed = true;
    };
  }, []);

  return (
    <div className="flex items-center gap-3 rounded-md bg-stone-100 p-3 text-sm text-stone-700">
      {/* eslint-disable-next-line @next/next/no-img-element -- この画面で作った QR */}
      {qr && <img src={qr} alt="撮影用のページの QR" className="h-28 w-28 shrink-0 rounded" />}
      <p>
        スマホで QR を読み、撮影用のページを開いたままにしてください。映像はスマホの画面に出ます。
        <span className="mt-1 block text-xs">USB は充電だけに使います（「ウェブカメラ」は切る）。スマホは、この PC と同じアカウントでログインします。</span>
      </p>
    </div>
  );
}
