import "server-only";
import { query, withActor, type Actor } from "@/lib/db";
import { customerBrandName } from "@/lib/brand";
import { getCompanyProfile } from "@/lib/company";
import { privacyText } from "@/lib/customer-privacy";
import { parseExtension } from "@/lib/warranty-calc";

// 製品登録で延びる保証の長さの設定（標準とシリーズごと。仕様書 F4）。計算は core.v_unit_warranty が行う

export type WarrantySettings = { standard: string | null; openDate: string | null; series: { id: number; name: string; extension: string | null }[] };
type R = { ok: boolean; message: string };

export async function getWarrantySettings(): Promise<WarrantySettings> {
  const [[s], [open], series] = await Promise.all([
    query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'warranty_extension'`),
    query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'registration_open_date'`),
    query<{ id: number; name: string; extension: string | null }>(
      `SELECT id::int AS id, name, warranty_extension AS extension FROM core.listing_series ORDER BY sort_order, id`,
    ),
  ]);
  return { standard: s?.v ?? null, openDate: open?.v ?? null, series };
}

/** 標準（seriesId なし）か、シリーズの値を保存する。シリーズは空にすると標準に戻る */
export async function saveExtension(actor: Actor, seriesId: number | null, n: unknown, unit: unknown): Promise<R> {
  const p = parseExtension(n, unit);
  if (!p.ok) return p;
  if (seriesId === null) {
    if (p.value === null) return { ok: false, message: "標準は空にできません。延ばさないときは 0 を入れてください。" };
    await withActor(actor, (c) => c.query(`UPDATE core.settings SET value = to_jsonb($1::text) WHERE key = 'warranty_extension'`, [p.value]));
  } else {
    const r = await withActor(actor, (c) => c.query(`UPDATE core.listing_series SET warranty_extension = $2 WHERE id = $1`, [seriesId, p.value]));
    if (r.rowCount !== 1) return { ok: false, message: "そのシリーズはありません。" };
  }
  return { ok: true, message: p.value === null ? "標準を使うようにしました。" : "保存しました。これから登録する分に使います。" };
}

/** 製品登録の受付を始める日。空にすると受付を止める。ready は、確認コードのメールを送れる環境か */
export async function saveOpenDate(actor: Actor, raw: unknown, ready: boolean): Promise<R> {
  const day = typeof raw === "string" ? raw.trim() : "";
  if (day !== "") {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
    if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== day) return { ok: false, message: "日付を選んでください。" };
    if (!ready) return { ok: false, message: "確認コードのメールを送れないので、受付を始められません。「設定 → Gmail」で、送信も許してつないでください。" };
    if (!privacyText(customerBrandName(), await getCompanyProfile())) {
      return { ok: false, message: "個人情報の取り扱いのページがまだ出せないので、受付を始められません。「設定 → 自社の情報」で、会社の名前と代表者を入れてください。" };
    }
  }
  await withActor(actor, (c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'registration_open_date'`, [JSON.stringify(day || null)]));
  return { ok: true, message: day ? `${day} から製品登録を受け付けます。` : "製品登録の受付を止めました。" };
}
