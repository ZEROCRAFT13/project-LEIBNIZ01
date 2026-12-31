import "server-only";
import { bidRange, checkBid, targetLabel, updatedTargetIds, type BidChange, type BidTarget } from "@/lib/amazon-ads/bids-calc";
import { adsConfigFromEnv, type AdProduct, type AdsConfig } from "@/lib/amazon-ads/calc";
import { AdsError, updateTargets, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import { activeRule } from "@/lib/amazon-ads/pacing";
import { pacedBid } from "@/lib/amazon-ads/pacing-calc";
import { targetBidBody, updateResult } from "@/lib/amazon-ads/proposal-calc";
import { query, withActor, type Actor } from "@/lib/db";

// 広告の運用：キャンペーンの入札（キーワード・オートのまとまり・商品ごと）を見る・代表が変える。
//   ・代表が押したときだけ広告 API で変える（ルール4：人の操作）。変えた結果は変更案の表に origin = 'manual' で残す
//   ・時間帯の自動運用の対象なら、基本の入札を変え、いまの時間帯の割合を掛けた額を Amazon に送る

/** 配信できるターゲット（除外・止めたものは入れない）の入札。b は動いている自動運用の基本の入札 */
const TARGETS = `SELECT t.campaign_id, t.target_id, t.target_type, t.expression, t.match_type, t.ad_group_id, g.name AS group_name,
        coalesce(b.base_bid, t.bid, g.default_bid)::int AS bid, coalesce(t.bid, g.default_bid)::int AS sent
   FROM core.ad_targets t
   LEFT JOIN core.ad_groups g ON g.ad_group_id = t.ad_group_id
   LEFT JOIN (core.ad_pacing_bases b JOIN core.ad_pacing_rules r ON r.id = b.rule_id AND r.status = 'active') ON b.target_id = t.target_id
        AND EXISTS (SELECT 1 FROM core.ad_pacing_campaigns pc WHERE pc.rule_id = b.rule_id AND pc.campaign_id = t.campaign_id)
  WHERE t.level = 'ad_group' AND NOT t.negative AND t.state = 'ENABLED' AND coalesce(t.bid, g.default_bid) IS NOT NULL`;
type Row = { campaign_id: string; target_id: string; target_type: string; expression: string; match_type: string | null; ad_group_id: string; group_name: string | null; bid: number; sent: number };

export type CampaignBids = {
  targets: BidTarget[];
  /** まだ中身を読み込んでいないとき：この画面で作ったときの入札 */
  initial: number | null;
};

export async function listCampaignBids(): Promise<Map<string, CampaignBids>> {
  const [rows, drafts] = await Promise.all([
    query<Row>(`${TARGETS} ORDER BY t.campaign_id, g.name, t.target_type, t.expression, t.target_id`),
    query<{ campaign_id: string; bid: number }>(`SELECT campaign_id, default_bid::int AS bid FROM core.ad_campaign_drafts WHERE campaign_id IS NOT NULL`),
  ]);
  const out = new Map<string, CampaignBids>(drafts.map((d) => [d.campaign_id, { targets: [], initial: d.bid }]));
  for (const r of rows) {
    const cur = out.get(r.campaign_id) ?? { targets: [], initial: null };
    cur.targets.push({ targetId: r.target_id, label: targetLabel(r.target_type, r.expression, r.match_type), groupName: r.group_name, bid: r.bid, sent: r.sent });
    out.set(r.campaign_id, cur);
  }
  return out;
}

export async function changeBids(
  userId: number,
  campaignId: string,
  changes: BidChange[],
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const actor: Actor = { kind: "user", userId };
  const [c] = await query<{ ad_product: AdProduct; state: string; daily_budget: number | null }>(
    `SELECT ad_product, upper(coalesce(state, '')) AS state, daily_budget::int AS daily_budget FROM core.ad_campaigns WHERE campaign_id = $1`,
    [campaignId],
  );
  if (!c) return { ok: false, message: "そのキャンペーンはありません。" };
  if (c.state === "ARCHIVED") return { ok: false, message: "削除したキャンペーンは変えられません。" };
  const active = await activeRule();
  const rule = active?.campaignIds.includes(campaignId) ? active : null;
  const rows = new Map((await query<Row>(`${TARGETS} AND t.campaign_id = $1`, [campaignId])).map((r) => [r.target_id, r]));

  const todo: { row: Row; to: number; send: number }[] = [];
  const [last] = rule
    ? await query<{ pct: number }>(`SELECT multiplier_pct::int AS pct FROM core.ad_auto_changes WHERE rule_id = $1 AND campaign_id = $2 AND ok ORDER BY at DESC, id DESC LIMIT 1`, [rule.id, campaignId])
    : [];
  for (const x of changes) {
    const row = rows.get(x.targetId);
    // 画面を開いたあとに、案の反映や読み込みで変わっていたら、知らないまま上書きしない
    if (!row || row.bid !== x.from) return { ok: false, message: "画面を開いたあとに入札が変わっています。画面を読み直してください。" };
    const bad = checkBid(x.to, { dailyBudget: c.daily_budget, maxBid: rule?.maxBid ?? null });
    if (bad) return { ok: false, message: bad };
    if (x.to !== row.bid) todo.push({ row, to: x.to, send: rule ? pacedBid(x.to, last?.pct ?? 100, rule.maxBid) : x.to });
  }
  if (todo.length === 0) return { ok: false, message: "入札が今と同じです。" };

  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。設定 → Amazon 広告で選んでください。" };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };

  let changed = 0;
  let error: string | null = null;
  for (let i = 0; i < todo.length; i += 100) {
    const chunk = todo.slice(i, i + 100);
    let done = new Set<string>();
    let why: string | null = null;
    try {
      const bodies = chunk.map((t) => targetBidBody(c.ad_product, t.row.target_id, t.send));
      const body = await updateTargets(call, c.ad_product, c.ad_product === "sd" ? bodies.flat() : { targets: bodies.flatMap((b) => (b as { targets: unknown[] }).targets) }, f);
      done = new Set(updatedTargetIds(c.ad_product, body, chunk.map((t) => t.row.target_id)));
      if (done.size < chunk.length) {
        const r = updateResult(c.ad_product, body);
        why = r.ok ? "Amazon が一部を受け付けませんでした" : r.error;
      }
    } catch (e) {
      why = e instanceof AdsError ? e.message : "広告 API につながりませんでした。";
    }
    changed += done.size;
    error ??= why;
    await withActor(actor, async (db) => {
      for (const t of chunk.filter((x) => done.has(x.row.target_id))) {
        await db.query(`UPDATE core.ad_targets SET bid = $2 WHERE target_id = $1`, [t.row.target_id, t.send]);
        if (rule)
          await db.query(
            `INSERT INTO core.ad_pacing_bases (rule_id, target_id, campaign_id, base_bid, last_bid) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (rule_id, target_id) DO UPDATE SET base_bid = $4, last_bid = $5, set_at = now()`,
            [rule.id, t.row.target_id, campaignId, t.to, t.send],
          );
      }
      // 記録：同じ広告グループ・同じ額の変更は1行にまとめる（まとめて変えたときに「最近決まった案」が埋まらないように）。どれを変えたかは basis に残す
      const groups = new Map<string, typeof chunk>();
      for (const t of chunk) {
        const key = [t.row.ad_group_id, t.row.bid, t.to, done.has(t.row.target_id)].join(":");
        groups.set(key, [...(groups.get(key) ?? []), t]);
      }
      for (const g of groups.values()) {
        const [{ row, to }] = g;
        const ok = done.has(row.target_id);
        const names = g.map((t) => targetLabel(t.row.target_type, t.row.expression, t.row.match_type));
        await db.query(
          `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, target_id, current_value, proposed_value, reason, basis, origin, status, decided_by, decided_at, applied_at, error)
           VALUES ('bid', $1, $2, $3, $4, $5, $6, $7, $8, 'manual', $9, $10, now(), $11, $12)`,
          [
            c.ad_product, campaignId, row.ad_group_id, g.length === 1 ? row.target_id : null, row.bid, to,
            `代表が画面で${rule ? "基本の入札" : "入札"}を変えた（${g.length}件：${names.slice(0, 5).join("、")}${names.length > 5 ? " など" : ""}）`.slice(0, 500),
            JSON.stringify({ targetIds: g.map((t) => t.row.target_id), paced: rule ? "yes" : "no" }),
            ok ? "applied" : "failed", userId, ok ? new Date() : null, ok ? null : (why ?? "変えられませんでした").slice(0, 300),
          ],
        );
      }
    });
  }
  const sent = rule ? `いまの時間帯の割合を掛けて ${bidRange(todo.map((t) => t.send))} で送りました。` : "";
  return error === null
    ? { ok: true, message: `入札を${changed}件変えました。${sent}` }
    : { ok: false, message: `${changed > 0 ? `${changed}件は変えました。${todo.length - changed}件は` : "入札を"}変えられませんでした：${error}` };
}
