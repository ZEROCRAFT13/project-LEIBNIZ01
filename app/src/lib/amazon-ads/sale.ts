import "server-only";
import { budgetCapStatus, campaignGroups, subcapCheck, subcapStatus } from "@/lib/amazon-ads/cap";
import { saleDates, type SaleInput } from "@/lib/amazon-ads/sale-calc";
import { query, withActor } from "@/lib/db";
import type { PoolClient } from "pg";
import { createTask, findOpenTask } from "@/lib/tasks";

// セール（広告運用 追加設計書 7章）。
//   ・代表が登録 → 承認。承認したセールの期間だけ、時間帯の自動運用の毎時の処理が入札に倍率を掛ける（pacing.ts。1クリックの上限まで）
//   ・1日の予算の上乗せは、承認したときに「予算の変更案」を作り、代表が承認して反映する（自動にしない）。終わったら戻す案を作る
//     どちらも急ぐので、ToDo（至急）と「広告の運用」のいちばん上に出す
//   ・始める前に、対象のキャンペーンが配信中か確かめる。だめなら始めずに ToDo

export type SaleRow = {
  id: number; name: string; campaignIds: string[]; startsAt: Date; endsAt: Date; bidPct: number; budgetAdd: number;
  status: "registered" | "approved" | "active" | "ended" | "cancelled" | "blocked"; blockReason: string | null;
};

export async function listSales(): Promise<SaleRow[]> {
  return query<SaleRow>(
    `SELECT id::int AS id, name, campaign_ids AS "campaignIds", starts_at AS "startsAt", ends_at AS "endsAt", bid_pct AS "bidPct", budget_add AS "budgetAdd", status, block_reason AS "blockReason"
       FROM core.ad_sales ORDER BY (status IN ('registered', 'approved', 'active')) DESC, starts_at DESC LIMIT 30`,
  );
}

export async function registerSale(userId: number, s: SaleInput): Promise<{ ok: boolean; message: string }> {
  const camps = await query<{ id: string }>(`SELECT campaign_id AS id FROM core.ad_campaigns WHERE campaign_id = ANY($1) AND ad_product = 'sp'`, [s.campaignIds]);
  if (camps.length !== s.campaignIds.length) return { ok: false, message: "SP のキャンペーンだけを選んでください。" };
  await withActor({ kind: "user", userId }, (c) =>
    c.query(`INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, budget_add, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
      s.name, s.campaignIds, s.startsAt, s.endsAt, s.bidPct, s.budgetAdd, userId,
    ]),
  );
  return { ok: true, message: "セールを登録しました。中身を確かめて「承認する」を押すと、期間中に倍率が掛かります。" };
}

/** 予算の変更案（セールの上乗せ・戻し）を作り、至急の ToDo を出す */
async function budgetProposals(c: PoolClient, sale: { id: number; name: string; campaign_ids: string[]; budget_add: number }, phase: "up" | "down", when: string): Promise<number> {
  if (sale.budget_add <= 0) return 0;
  const camps = (await c.query<{ campaign_id: string; daily_budget: number | null }>(`SELECT campaign_id, daily_budget::int AS daily_budget FROM core.ad_campaigns WHERE campaign_id = ANY($1)`, [sale.campaign_ids])).rows;
  let n = 0;
  for (const cp of camps) {
    if (cp.daily_budget === null) continue;
    const proposed = phase === "up" ? cp.daily_budget + sale.budget_add : Math.max(100, cp.daily_budget - sale.budget_add);
    if (proposed === cp.daily_budget) continue;
    // 同じキャンペーンの承認待ちの予算の案は1つだけ。セールの上乗せがまだ承認されていなければ、戻す案は要らない（古くなったにする）
    const openRow = (await c.query<{ id: number; phase: string | null }>(
      `SELECT id::int AS id, basis->>'phase' AS phase FROM core.ad_change_proposals WHERE kind = 'budget' AND campaign_id = $1 AND status = 'proposed'`,
      [cp.campaign_id],
    )).rows[0];
    if (openRow) {
      await c.query(`UPDATE core.ad_change_proposals SET status = 'expired', error = $2 WHERE id = $1`, [openRow.id, phase === "down" ? "セールが終わった" : "セールの予算の案を先にする"]);
      if (phase === "down" && openRow.phase === "up") continue;
    }
    await c.query(
      `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason, basis) VALUES ('budget', 'sp', $1, $2, $3, $4, $5)`,
      [
        cp.campaign_id, cp.daily_budget, proposed,
        phase === "up"
          ? `セール「${sale.name}」の1日の予算の上乗せ（${sale.budget_add.toLocaleString("ja-JP")}円）です。${when}に合わせて承認してください。`
          : `セール「${sale.name}」が終わったので、1日の予算を上乗せ前に戻す案です。`,
        JSON.stringify({ saleId: sale.id, phase }),
      ],
    );
    n += 1;
  }
  if (n > 0) {
    const ref = `ads-sale:${sale.id}:${phase}`;
    if (!(await findOpenTask(c, "system", ref)))
      await createTask(c, { kind: "system" }, {
        title: phase === "up" ? `【至急】セール「${sale.name}」の予算の上乗せを承認（${n}本）` : `【至急】セール「${sale.name}」が終わりました：予算を戻す案を承認（${n}本）`,
        description: "「広告の運用」のいちばん上に出ています。承認するまで予算は変わりません。",
        roleCode: "ceo",
        sourceKind: "system",
        sourceRef: ref,
        dueAt: new Date(),
      });
  }
  return n;
}

export async function approveSale(userId: number, id: number, now: Date = new Date()): Promise<{ ok: boolean; message: string }> {
  const [s] = await query<{ id: number; name: string; campaign_ids: string[]; budget_add: number; status: string; starts_at: Date; ends_at: Date }>(
    `SELECT id::int AS id, name, campaign_ids, budget_add, status, starts_at, ends_at FROM core.ad_sales WHERE id = $1`, [id],
  );
  if (!s || s.status !== "registered") return { ok: false, message: "このセールはもう決まっています。" };
  if (s.ends_at <= now) return { ok: false, message: "もう終わった期間です。" };
  // 広告の1日の上限に、上乗せの分の残りがあるか（ルール4。上限は自動では上げない）
  if (s.budget_add > 0) {
    const cs = await budgetCapStatus();
    const need = s.budget_add * s.campaign_ids.length;
    if (cs.cap !== null && cs.used + cs.drafts + need > cs.cap)
      return { ok: false, message: `広告の1日の上限 ${cs.cap.toLocaleString("ja-JP")}円に、上乗せ ${need.toLocaleString("ja-JP")}円の残りがありません。上乗せを減らすか、上限を見直してください。` };
    // 内訳（PC／小物）の上限
    const groups = await campaignGroups();
    const st = await subcapStatus();
    for (const g of ["pc", "parts"] as const) {
      const n = s.campaign_ids.filter((id) => (groups.get(id) ?? "pc") === g).length;
      const sub = subcapCheck(st, g, s.budget_add * n);
      if (!sub.ok) return { ok: false, message: sub.message };
    }
  }
  const when = s.starts_at.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const n = await withActor({ kind: "user", userId }, async (c) => {
    await c.query(`UPDATE core.ad_sales SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [id, userId]);
    return budgetProposals(c, s, "up", `開始（${when}）`);
  });
  return { ok: true, message: `セールを承認しました。期間中は入札に倍率が掛かります（時間帯の自動運用に入っているキャンペーン）。${n > 0 ? `予算の上乗せの案を${n}本作りました。開始に合わせて承認してください。` : ""}` };
}

export async function cancelSale(userId: number, id: number): Promise<{ ok: boolean; message: string }> {
  const r = await withActor({ kind: "user", userId }, (c) =>
    c.query(`UPDATE core.ad_sales SET status = 'cancelled' WHERE id = $1 AND status IN ('registered', 'approved', 'active') RETURNING id`, [id]),
  );
  return r.rowCount ? { ok: true, message: "セールを取り消しました。次の毎時の処理から倍率は掛かりません（上乗せした予算は、予算の案で戻してください）。" } : { ok: false, message: "取り消せませんでした。" };
}

/** 毎時：始まった・終わったを記録する。終わったら予算を戻す案を作る */
export async function stepSales(now: Date = new Date()): Promise<{ started: number; ended: number; blocked: number }> {
  const out = { started: 0, ended: 0, blocked: 0 };
  const due = await query<{ id: number; name: string; campaign_ids: string[]; budget_add: number; status: string; starts_at: Date; ends_at: Date }>(
    `SELECT id::int AS id, name, campaign_ids, budget_add, status, starts_at, ends_at FROM core.ad_sales
      WHERE (status = 'approved' AND starts_at <= $1) OR (status = 'active' AND ends_at <= $1)`,
    [now],
  );
  for (const s of due) {
    await withActor({ kind: "system" }, async (c) => {
      if (s.status === "active" || s.ends_at <= now) {
        await c.query(`UPDATE core.ad_sales SET status = 'ended', ended_at = $2, started_at = coalesce(started_at, $2) WHERE id = $1`, [s.id, now]);
        await budgetProposals(c, s, "down", "");
        out.ended += 1;
        return;
      }
      const live = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.ad_campaigns WHERE campaign_id = ANY($1) AND upper(state) = 'ENABLED'`, [s.campaign_ids])).rows[0].n;
      if (live === 0) {
        await c.query(`UPDATE core.ad_sales SET status = 'blocked', block_reason = $2 WHERE id = $1`, [s.id, "対象のキャンペーンがどれも配信中ではありません（在庫切れで止まっているなど）"]);
        await createTask(c, { kind: "system" }, { title: `セール「${s.name}」を始められませんでした`, description: "対象のキャンペーンがどれも配信中ではありません。在庫と広告の状態を確かめてください。", roleCode: "ceo", sourceKind: "system", sourceRef: `ads-sale:${s.id}:blocked`, dueAt: new Date() });
        out.blocked += 1;
        return;
      }
      await c.query(`UPDATE core.ad_sales SET status = 'active', started_at = $2 WHERE id = $1`, [s.id, now]);
      // 始まったのに予算の上乗せをまだ承認していなければ、至急の ToDo にする（スマホへも知らせる）
      const waiting = (
        await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.ad_change_proposals WHERE status = 'proposed' AND basis ->> 'saleId' = $1::text AND basis ->> 'phase' = 'up'`, [s.id])
      ).rows[0].n;
      if (waiting > 0 && !(await findOpenTask(c, "system", `ads-sale:${s.id}:start`)))
        await createTask(c, { kind: "system" }, {
          title: `【至急】セール「${s.name}」が始まりました：予算の上乗せがまだです（${waiting}本）`,
          description: "入札の倍率はもう掛かっています。「広告の運用」のいちばん上で予算の上乗せを承認してください。",
          roleCode: "ceo",
          sourceKind: "system",
          sourceRef: `ads-sale:${s.id}:start`,
          dueAt: now,
        });
      out.started += 1;
    });
  }
  return out;
}

/** いま掛かっているセールの倍率（%。なければ null）。承認済みで期間の中のもの */
export async function activeSalePcts(now: Date = new Date()): Promise<Map<string, { pct: number; name: string }>> {
  const rows = await query<{ campaign_ids: string[]; bid_pct: number; name: string }>(
    `SELECT campaign_ids, bid_pct, name FROM core.ad_sales WHERE status IN ('approved', 'active') AND starts_at <= $1 AND ends_at > $1`, [now],
  );
  const out = new Map<string, { pct: number; name: string }>();
  for (const r of rows) for (const id of r.campaign_ids) if (!out.has(id) || out.get(id)!.pct < r.bid_pct) out.set(id, { pct: r.bid_pct, name: r.name });
  return out;
}

/** セールの日（キャンペーン × 日本時間の日付）。ふだんの判定の集計から外す */
export async function saleDaySet(): Promise<Set<string>> {
  const rows = await query<{ campaign_ids: string[]; starts_at: Date; ends_at: Date; ended_at: Date | null }>(
    `SELECT campaign_ids, starts_at, ends_at, ended_at FROM core.ad_sales WHERE status IN ('active', 'ended') OR (status = 'cancelled' AND approved_at IS NOT NULL AND starts_at < now())`,
  );
  const out = new Set<string>();
  for (const r of rows) for (const d of saleDates(r.starts_at, r.ended_at && r.ended_at < r.ends_at ? r.ended_at : r.ends_at)) for (const c of r.campaign_ids) out.add(`${c}\u0000${d}`);
  return out;
}

/** 終わったセールの結果：期間中と、直前の同じ長さの期間（キャンペーンの日ごとの実績） */
export async function saleResult(s: SaleRow): Promise<{ during: Totals; before: Totals }> {
  const dates = saleDates(s.startsAt, s.endsAt);
  const n = dates.length;
  const start = dates[0];
  const end = dates[n - 1];
  const sum = async (a: string, b: string) =>
    (await query<Totals>(
      `SELECT coalesce(sum(impressions), 0)::int AS impressions, coalesce(sum(clicks), 0)::int AS clicks, coalesce(sum(cost), 0)::int AS cost,
              coalesce(sum(orders), 0)::int AS orders, coalesce(sum(sales), 0)::int AS sales
         FROM core.ad_campaign_daily WHERE campaign_id = ANY($1) AND metric_date BETWEEN $2 AND $3`,
      [s.campaignIds, a, b],
    ))[0];
  const shift = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);
  return { during: await sum(start, end), before: await sum(shift(start, -n), shift(start, -1)) };
}
type Totals = { impressions: number; clicks: number; cost: number; orders: number; sales: number };

/** セールの始まり・終わりの時刻を過ぎたのに、まだ記録していないものがあるか（5分ごとの処理で、毎時を待たずに入札を変えるため） */
export async function saleTransitionDue(now: Date = new Date()): Promise<boolean> {
  const [r] = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM core.ad_sales WHERE (status = 'approved' AND starts_at <= $1) OR (status = 'active' AND ends_at <= $1)`,
    [now],
  );
  return (r?.n ?? 0) > 0;
}
