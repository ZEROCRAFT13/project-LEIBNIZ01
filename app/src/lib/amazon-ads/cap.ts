import "server-only";
import { query, withActor } from "@/lib/db";

// 広告の1日の上限（仕様書 F14、CLAUDE.md ルール4）。配信中のキャンペーンの1日の予算の合計を、この額より上にしない。
//   ・決める・変えるのは人だけ（DB のトリガーでも止める）。自動の処理は変えられず、消せない
//   ・予算を上げる案の承認・再開・新しい広告の作成・Claude の案・自動運用で守る

export type CapStatus = { cap: number | null; used: number; drafts: number; room: number | null; setAt: Date | null };

/** 上限と、配信中のキャンペーンの予算の合計・まだ作っていない下書きの予算の合計・残り */
/** 配信中に数えるキャンペーン：有効で、セール専用の終わる日時（このシステムで作ったもの）を過ぎていない */
const LIVE = `upper(c.state) = 'ENABLED' AND NOT EXISTS (SELECT 1 FROM core.ad_campaign_drafts d WHERE d.campaign_id = c.campaign_id AND d.ends_at <= now())`;

export async function budgetCapStatus(): Promise<CapStatus> {
  const [[c], [u], [d]] = await Promise.all([
    query<{ daily_cap: number; set_at: Date }>(`SELECT daily_cap, set_at FROM core.ad_budget_cap WHERE id = 1`),
    query<{ n: number }>(`SELECT coalesce(sum(daily_budget), 0)::int AS n FROM core.ad_campaigns c WHERE ${LIVE}`),
    query<{ n: number }>(`SELECT coalesce(sum(daily_budget), 0)::int AS n FROM core.ad_campaign_drafts WHERE status IN ('draft', 'failed') AND campaign_id IS NULL`),
  ]);
  const cap = c ? c.daily_cap : null;
  return { cap, used: u.n, drafts: d.n, room: cap === null ? null : cap - u.n, setAt: c?.set_at ?? null };
}

/** 合計を delta 円増やしてよいか（上限がなければよい）。だめなら理由 */
export function capCheck(cap: number | null, used: number, delta: number): { ok: true } | { ok: false; message: string } {
  if (cap === null || delta <= 0 || used + delta <= cap) return { ok: true };
  return {
    ok: false,
    message: `広告の1日の上限 ${cap.toLocaleString("ja-JP")}円を超えます（配信中の合計 ${used.toLocaleString("ja-JP")}円 ＋ ${delta.toLocaleString("ja-JP")}円）。上限は「広告の運用」で代表が変えられます。`,
  };
}

type BudgetCand = { kind: string; currentValue: number | null; proposedValue: number | null; reason: string; basis: Record<string, unknown> };

/**
 * 予算を上げる案を、上限の残りまでにする（100円単位。残りが100円未満なら出さない）。後ろの案から順に見る（DB に入る順の逆）。
 * 下げる案・ほかの案はそのまま。新しい並びを返す
 */
export function clipBudgetIncreases<T extends BudgetCand>(cands: T[], cap: number, room: number): T[] {
  const out = [...cands];
  let left = room;
  for (let i = out.length - 1; i >= 0; i--) {
    const x = out[i];
    if (x.kind !== "budget" || x.currentValue === null || x.proposedValue === null || x.proposedValue <= x.currentValue) continue;
    const up = Math.min(x.proposedValue - x.currentValue, Math.floor(Math.max(0, left) / 100) * 100);
    if (up < 100) {
      out.splice(i, 1);
      continue;
    }
    if (up < x.proposedValue - x.currentValue) {
      out[i] = {
        ...x,
        proposedValue: x.currentValue + up,
        reason: `${x.reason}（広告の1日の上限 ${cap.toLocaleString("ja-JP")}円の残りまでにしました）`,
        basis: { ...x.basis, cap, capRoom: left },
      };
    }
    left -= up;
  }
  return out;
}

/** 上限を決める・変える（人だけ）。消すことはできない */
export async function setBudgetCap(userId: number, value: unknown): Promise<{ ok: boolean; message: string }> {
  const n = typeof value === "string" ? Number(value.normalize("NFKC").replace(/[,円\s]/g, "")) : typeof value === "number" ? value : NaN;
  if (!Number.isInteger(n) || n < 100 || n > 1_000_000) return { ok: false, message: "1日の上限は 100〜1,000,000円の整数にしてください。" };
  await withActor({ kind: "user", userId }, (c) =>
    c.query(
      `INSERT INTO core.ad_budget_cap (id, daily_cap, set_by) VALUES (1, $1, $2)
       ON CONFLICT (id) DO UPDATE SET daily_cap = EXCLUDED.daily_cap, set_by = EXCLUDED.set_by, set_at = now()`,
      [n, userId],
    ),
  );
  return { ok: true, message: `広告の1日の上限を ${n.toLocaleString("ja-JP")}円にしました。` };
}

// ---------- 内訳：PC と小物それぞれの1日の上限（追加設計書 14章） ----------

export type Grp = "pc" | "parts";
export const GRP_LABEL: Record<Grp, string> = { pc: "PC", parts: "小物" };

/** キャンペーン → まとまり（広告している機種がすべて小物なら小物、それ以外は PC） */
export async function campaignGroups(): Promise<Map<string, Grp>> {
  const rows = await query<{ campaign_id: string; parts: boolean }>(
    `SELECT c.campaign_id,
            coalesce(bool_and(k.kind = 'parts') FILTER (WHERE k.id IS NOT NULL), false) AS parts
       FROM core.ad_campaigns c
       LEFT JOIN core.ad_ads a ON a.campaign_id = c.campaign_id AND a.state <> 'ARCHIVED'
       LEFT JOIN core.amazon_listings l ON l.asin = ANY(a.asins) OR l.seller_sku = ANY(a.seller_skus)
       LEFT JOIN core.skus k ON k.id = l.sku_id
      GROUP BY c.campaign_id`,
  );
  return new Map(rows.map((r) => [r.campaign_id, r.parts ? "parts" : "pc"]));
}

export type SubcapStatus = Record<Grp, { cap: number | null; used: number }>;

export async function subcapStatus(): Promise<SubcapStatus> {
  const [caps, live, groups] = await Promise.all([
    query<{ grp: Grp; daily_cap: number }>(`SELECT grp, daily_cap FROM core.ad_budget_subcaps`),
    query<{ campaign_id: string; b: number }>(`SELECT campaign_id, coalesce(daily_budget, 0)::int AS b FROM core.ad_campaigns c WHERE ${LIVE}`),
    campaignGroups(),
  ]);
  const out: SubcapStatus = { pc: { cap: null, used: 0 }, parts: { cap: null, used: 0 } };
  for (const c of caps) out[c.grp].cap = c.daily_cap;
  for (const l of live) out[groups.get(l.campaign_id) ?? "pc"].used += l.b;
  return out;
}

/** まとまりの合計を delta 円増やしてよいか（内訳の上限がなければよい） */
export function subcapCheck(st: SubcapStatus, grp: Grp, delta: number): { ok: true } | { ok: false; message: string } {
  const s = st[grp];
  if (s.cap === null || delta <= 0 || s.used + delta <= s.cap) return { ok: true };
  return {
    ok: false,
    message: `${GRP_LABEL[grp]}の1日の上限 ${s.cap.toLocaleString("ja-JP")}円を超えます（配信中の${GRP_LABEL[grp]}の合計 ${s.used.toLocaleString("ja-JP")}円 ＋ ${delta.toLocaleString("ja-JP")}円）。上限は「広告の運用」で代表が変えられます。`,
  };
}

export async function setSubcap(userId: number, grp: unknown, value: unknown): Promise<{ ok: boolean; message: string }> {
  if (grp !== "pc" && grp !== "parts") return { ok: false, message: "まとまりが分かりません。" };
  const n = typeof value === "string" ? Number(value.normalize("NFKC").replace(/[,円\s]/g, "")) : typeof value === "number" ? value : NaN;
  if (!Number.isInteger(n) || n < 100 || n > 1_000_000) return { ok: false, message: "1日の上限は 100〜1,000,000円の整数にしてください。" };
  const [whole] = await query<{ daily_cap: number }>(`SELECT daily_cap FROM core.ad_budget_cap WHERE id = 1`);
  if (whole && n > whole.daily_cap) return { ok: false, message: `全体の1日の上限（${whole.daily_cap.toLocaleString("ja-JP")}円）より大きくはできません。` };
  await withActor({ kind: "user", userId }, (c) =>
    c.query(
      `INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) VALUES ($1, $2, $3)
       ON CONFLICT (grp) DO UPDATE SET daily_cap = EXCLUDED.daily_cap, set_by = EXCLUDED.set_by, set_at = now()`,
      [grp, n, userId],
    ),
  );
  return { ok: true, message: `${GRP_LABEL[grp]}の1日の上限を ${n.toLocaleString("ja-JP")}円にしました。` };
}
