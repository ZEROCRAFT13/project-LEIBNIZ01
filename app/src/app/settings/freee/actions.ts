"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { checkFreeeConnection, disconnectFreee } from "@/lib/freee/connection";
import { brandName } from "@/lib/brand";

// freee との接続の操作。最初に requireFinance で「代表・管理がログインしているか」を確かめる。

export type FreeeState = { ok: boolean; message: string; at: number } | null;

/** 接続の確認：勘定科目と口座が読めるか */
export async function checkFreeeAction(): Promise<FreeeState> {
  const viewer = await requireFinance("/settings/freee");
  const config = freeeConfigFromEnv();
  if (!config) return { ok: false, message: "freee の鍵が設定されていません。", at: Date.now() };
  const r = await checkFreeeConnection(viewer.user.id, config);
  refresh();
  if (!r.ok) return { ok: false, message: r.error, at: Date.now() };
  return { ok: true, message: `つながっています。勘定科目 ${r.accountItems}件、口座 ${r.walletables}件を読めました。`, at: Date.now() };
}

/** 接続を解除する */
export async function disconnectFreeeAction(): Promise<FreeeState> {
  const viewer = await requireFinance("/settings/freee");
  const done = await disconnectFreee(viewer.user.id);
  refresh();
  return {
    ok: true,
    message: done
      ? `解除しました。freee の「連携中のアプリ」からも ${brandName()} のアプリを外してください。`
      : "つないでいませんでした。",
    at: Date.now(),
  };
}
