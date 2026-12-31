"use client";

import { useState, useTransition } from "react";
import { Card } from "@/components/ui";
import { FAILED, input, primary } from "../[mgmtNo]/style";
import { confirmSerialAction } from "./actions";

/** 届いた製品のシリアルを、お客様が本体のシールを見て入れる。合えば、保証と製品登録のページへ */
export function SerialCard({ token, left, reload }: { token: string; left: number; reload: () => void }) {
  const [serial, setSerial] = useState("");
  const [found, setFound] = useState<{ mgmtNo: string; serial: string } | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      try {
        const r = await confirmSerialAction(token, serial);
        setError(r.ok ? "" : r.message);
        if (!r.ok) return;
        setFound({ mgmtNo: r.mgmtNo, serial: serial.normalize("NFKC").replace(/[^0-9A-Za-z]/g, "").toUpperCase() });
        setSerial("");
        reload();
      } catch {
        setError(FAILED);
      }
    });
  return (
    <Card title="届いた製品の確認">
      <div className="flex flex-col gap-4 px-5 py-4 leading-7">
        {found && (
          <div role="status" className="flex flex-col gap-2">
            <p className="font-bold text-green-900">ご注文の製品と確かめました。</p>
            <a href={`/r/${found.mgmtNo}#k=${found.serial}`} className={primary}>
              製品のページを開く（保証・製品登録）
            </a>
          </div>
        )}
        {left === 0 ? (
          !found && <p>製品シリアルを確かめ済みです。保証の期限は、本体のシールの QR コードから確かめられます。</p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            className="flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1.5">
              <span className="font-bold">製品シリアル</span>
              <span className="text-sm leading-6 text-stone-600">商品が届いたら、本体のシールにある英数字12文字を入れてください。ご注文の製品かどうかを確かめます。</span>
              <input value={serial} onChange={(e) => setSerial(e.target.value)} required maxLength={20} autoComplete="off" autoCapitalize="characters" className={`${input} font-mono`} />
            </label>
            <button type="submit" disabled={pending} className={primary}>
              {pending ? "確かめています…" : "確かめる"}
            </button>
          </form>
        )}
        {error && (
          <p role="alert" className="text-sm leading-6 text-[#8a1c12]">
            {error}
          </p>
        )}
      </div>
    </Card>
  );
}
