import "server-only";
import type { PoolClient } from "pg";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { isMgmtNo } from "@/lib/codes";
import { query, withActor } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { parseProductSerial } from "@/lib/product-page-calc";
import { MISS_LIMIT, MISS_MINUTES, parseOrderNo, registrationDeadline, WAIT_DAYS } from "@/lib/registration-calc";
import { completeTask, findOpenTask } from "@/lib/tasks";

// お客様の製品登録（仕様書 F4）：個体と注文を確かめて結びつけ、保証を延ばす。
//   ・customerId は、本人確認の済んだログイン（lib/pii/customer-login の findCustomer）から渡す。画面から来た値を使わない
//   ・自社から出した個体は、出荷のときに注文と結びついているので、注文番号は聞かない
//   ・FBA の個体は、Amazon の発送の記録と、注文番号・機種・台数を照らす。どこが合わないかは返さない
//   ・発送の記録がまだなければ「確認中」で受け、毎時の取り込みのあとに確かめ直す。期限は申し込んだ日で決める

const SYSTEM = { kind: "system" } as const;

export type RegisterResult =
  | "registered"
  /** 発送の記録がまだ届いていない。申し込みは受けた */
  | "pending"
  /** 注文番号が要る（形がちがうときも） */
  | "order_required"
  | "mismatch"
  | "too_many"
  | "expired"
  /** 別の人の登録がある・返品された注文など。人が確かめる */
  | "needs_person"
  | "not_shipped"
  | "not_found"
  /** 受付を始めていない */
  | "closed";

/** 個体の行（registration-requests.ts でも使う） */
export type Unit = { id: number; skuId: number; status: string; destination: string | null; shippedAt: Date | null };
export type Link = { orderId: number; orderNo: string; isFba: boolean; status: string };
type Match = { kind: "wait" } | { kind: "mismatch" } | { kind: "ok"; shippedOn: string; qty: number };

export const openedOn = async (c: PoolClient) => (await c.query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'registration_open_date'`)).rows[0]?.v ?? null;

/** お客様の製品登録を受け付けているか */
export async function registrationOpen(): Promise<boolean> {
  const [r] = await query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'registration_open_date'`);
  return Boolean(r?.v && r.v <= todayJst()); // 今日の日付は、DB を読んだあとに見る（先に見ると、画面を前もって作るときに止まる）
}

export async function linkOf(c: PoolClient, unitId: number): Promise<Link | null> {
  const r = await c.query<Link>(
    `SELECT o.id AS "orderId", o.external_order_no AS "orderNo", o.is_fba AS "isFba", o.status
       FROM core.order_units ou JOIN core.orders o ON o.id = ou.order_id WHERE ou.unit_id = $1 AND ou.unlinked_at IS NULL`,
    [unitId],
  );
  return r.rows[0] ?? null;
}

/** FBA の個体と注文番号を、発送の記録と照らす。発送日は、保証の起算日（core.v_unit_warranty）と同じ決め方 */
export async function matchFba(c: PoolClient, unit: Unit, link: Link | null, orderNo: string): Promise<Match> {
  if (link && link.orderNo !== orderNo) return { kind: "mismatch" };
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('fba-order:' || $1))`, [orderNo]); // 同じ注文の2台を同時に登録しても台数を超えない
  const [o] = (
    await c.query<{ isFba: boolean; status: string; linked: number }>(
      `SELECT o.is_fba AS "isFba", o.status,
              (SELECT count(*) FROM core.order_units ou JOIN core.units u ON u.id = ou.unit_id
                WHERE ou.order_id = o.id AND ou.unlinked_at IS NULL AND u.sku_id = $2 AND u.id <> $3) AS linked
         FROM core.orders o WHERE o.channel = 'amazon' AND o.external_order_no = $1`,
      [orderNo, unit.skuId, unit.id],
    )
  ).rows;
  if (o && (!o.isFba || o.status === "cancelled" || o.status === "returned")) return { kind: "mismatch" };
  const [s] = (
    await c.query<{ rows: number; unknown: number; at: Date | null; qty: number }>(
      `SELECT count(*) AS rows, count(*) FILTER (WHERE l.id IS NULL) AS unknown,
              max(f.shipped_at) FILTER (WHERE l.sku_id = $2) AS at, coalesce(sum(f.qty) FILTER (WHERE l.sku_id = $2), 0) AS qty
         FROM core.fba_customer_shipments f LEFT JOIN core.amazon_listings l ON l.seller_sku = f.seller_sku WHERE f.order_no = $1`,
      [orderNo, unit.skuId],
    )
  ).rows;
  // 出品が機種に結びついていない発送も、機種が分かるまで待つ（お客様の間違いではない）
  if (!s.at) return s.rows === 0 || s.unknown > 0 ? { kind: "wait" } : { kind: "mismatch" };
  if ((o?.linked ?? 0) >= s.qty) return { kind: "mismatch" };
  return { kind: "ok", shippedOn: todayJst(s.at), qty: s.qty };
}

/** 照合できた FBA の注文と個体を結びつける。注文がまだなければ、発送の記録から作る（注文日と金額は空） */
export async function linkFba(c: PoolClient, unit: Unit, orderNo: string, qty: number): Promise<number> {
  let [o] = (await c.query<{ id: number }>(`SELECT id FROM core.orders WHERE channel = 'amazon' AND external_order_no = $1`, [orderNo])).rows;
  if (!o) {
    [o] = (
      await c.query<{ id: number }>(
        `INSERT INTO core.orders (channel, external_order_no, is_fba, status, shipped_at, source)
         SELECT 'amazon', $1, true, 'shipped', min(shipped_at), 'fba_shipment' FROM core.fba_customer_shipments WHERE order_no = $1 RETURNING id`,
        [orderNo],
      )
    ).rows;
  }
  const [line] = (
    await c.query<{ id: number; total: number }>(`SELECT min(id) AS id, coalesce(sum(qty), 0) AS total FROM core.order_lines WHERE order_id = $1 AND sku_id = $2`, [o.id, unit.skuId])
  ).rows;
  if (line.id === null) {
    await c.query(`INSERT INTO core.order_lines (order_id, sku_id, description, qty) SELECT $1, id, code, $3 FROM core.skus WHERE id = $2`, [o.id, unit.skuId, qty]);
  } else if (line.total < qty) {
    await c.query(`UPDATE core.order_lines SET qty = qty + $2 WHERE id = $1`, [line.id, qty - line.total]); // あとから届いた分
  }
  await c.query(`INSERT INTO core.order_units (order_id, unit_id, link_method) VALUES ($1, $2, 'product_registration')`, [o.id, unit.id]);
  await c.query(`UPDATE core.units SET status = 'shipped' WHERE id = $1 AND status = 'at_fba'`, [unit.id]); // 売れたと分かったので、在庫から外す
  return o.id;
}

export const UNIT = `id, sku_id AS "skuId", status, ship_destination AS destination, shipped_at AS "shippedAt"`;

type Saved = {
  unitId: number;
  customerId: number;
  appliedAt: Date;
  verification: "pending" | "verified" | "not_required";
  orderId: number | null;
  orderNo: string | null;
  /** 人が確かめて認めたとき */
  note?: string;
  shipDate?: string | null;
};

/** 登録の行を書く（前の行が「失敗」「確認中」なら書き替える）。決まったら、同じ人の開いている申請を閉じる */
export async function saveRegistration(c: PoolClient, r: Saved): Promise<void> {
  await c.query(
    `INSERT INTO core.product_registrations AS r (unit_id, customer_id, order_id, registered_at, verification, claimed_order_no, verification_note, confirmed_ship_date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (unit_id) DO UPDATE SET customer_id = EXCLUDED.customer_id, order_id = EXCLUDED.order_id, registered_at = EXCLUDED.registered_at,
       verification = EXCLUDED.verification, claimed_order_no = EXCLUDED.claimed_order_no, verification_note = EXCLUDED.verification_note,
       confirmed_ship_date = EXCLUDED.confirmed_ship_date,
       warranty_extension = CASE WHEN r.verification = 'failed' THEN EXCLUDED.warranty_extension ELSE r.warranty_extension END`,
    [r.unitId, r.customerId, r.orderId, r.appliedAt, r.verification, r.orderNo, r.note ?? null, r.shipDate ?? null],
  );
  if (r.verification !== "pending") await closeRequests(c, r.unitId, r.customerId);
}

/** 注文番号で登録できたので、人が確かめる申請は要らなくなった */
async function closeRequests(c: PoolClient, unitId: number, customerId: number): Promise<void> {
  const [q] = (
    await c.query<{ id: number }>(
      `UPDATE core.registration_requests SET status = 'closed', decided_at = now() WHERE unit_id = $1 AND customer_id = $2 AND status = 'open' RETURNING id`,
      [unitId, customerId],
    )
  ).rows;
  const task = q && (await findOpenTask(c, "system", `registration-request:${q.id}`));
  if (task) await completeTask(c, SYSTEM, task.id, "注文番号で登録できた");
}

export async function registerProduct(customerId: number, rawMgmtNo: unknown, rawSerial: unknown, rawOrderNo: unknown, now: Date = new Date()): Promise<RegisterResult> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  const serial = parseProductSerial(rawSerial);
  if (!isMgmtNo(no) || !serial) return "not_found";
  return withActor(SYSTEM, async (c): Promise<RegisterResult> => {
    const opened = await openedOn(c);
    const today = todayJst(now);
    if (!opened || today < opened) return "closed";
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('registration:' || $1))`, [customerId]); // 同時に送って回数の上限を超えない
    const [unit] = (await c.query<Unit>(`SELECT ${UNIT} FROM core.units WHERE mgmt_no = $1 AND product_serial = $2 AND asset_class = 'product' FOR UPDATE`, [no, serial])).rows;
    if (!unit) return "not_found";

    const [had] = (
      await c.query<{ customerId: number; verification: string; at: Date }>(
        `SELECT customer_id AS "customerId", verification, registered_at AS at FROM core.product_registrations WHERE unit_id = $1`,
        [unit.id],
      )
    ).rows;
    const live = had && had.verification !== "failed" ? had : null;
    if (live && live.customerId !== customerId) return "needs_person";
    if (live && live.verification !== "pending") return "registered";
    if (!unit.shippedAt || !unit.destination) return "not_shipped";
    // 確認中のまま注文番号を入れ直しても、はじめに申し込んだ日で決める
    const appliedAt = live?.at ?? now;
    const save = (verification: Saved["verification"], orderId: number | null, orderNo: string | null) =>
      saveRegistration(c, { unitId: unit.id, customerId, appliedAt, verification, orderId, orderNo });

    const link = await linkOf(c, unit.id);
    if (unit.status === "returned" || unit.status === "scrapped" || link?.status === "returned" || link?.status === "cancelled") return "needs_person";
    if (link && !link.isFba) {
      if (today > registrationDeadline(todayJst(unit.shippedAt), opened)) return "expired";
      await save("not_required", link.orderId, null);
      return "registered";
    }
    if (unit.destination !== "fba") return "needs_person"; // 注文と結びつけずに出した個体

    const orderNo = parseOrderNo(rawOrderNo);
    if (!orderNo) return "order_required";
    const [m] = (
      await c.query<{ unit: number; customer: number }>(
        `SELECT count(*) FILTER (WHERE unit_id = $1) AS unit, count(*) FILTER (WHERE customer_id = $2) AS customer
           FROM core.registration_misses WHERE (unit_id = $1 OR customer_id = $2) AND created_at > $3::timestamptz - make_interval(mins => $4)`,
        [unit.id, customerId, now, MISS_MINUTES],
      )
    ).rows;
    if (m.unit >= MISS_LIMIT || m.customer >= MISS_LIMIT) return "too_many";
    const match = await matchFba(c, unit, link, orderNo);
    // 「確認中」も数える（でたらめな番号を何度も試せないように）
    if (match.kind !== "ok") await c.query(`INSERT INTO core.registration_misses (unit_id, customer_id, created_at) VALUES ($1, $2, $3)`, [unit.id, customerId, now]);
    if (match.kind === "mismatch") return "mismatch";
    if (match.kind === "wait") {
      await save("pending", null, orderNo);
      return "pending";
    }
    if (todayJst(appliedAt) > registrationDeadline(match.shippedOn, opened)) return "expired";
    await save("verified", link?.orderId ?? (await linkFba(c, unit, orderNo, match.qty)), orderNo);
    return "registered";
  });
}

/** 確認中の登録を、届いた発送の記録で確かめ直す（毎時の取り込みのあと）。長く届かないものは、人に知らせる */
export async function settlePendingRegistrations(now: Date = new Date()): Promise<{ registered: number; failed: number; waiting: number }> {
  const sum = { registered: 0, failed: 0, waiting: 0 };
  const rows = await query<{ id: number; unitId: number }>(
    `SELECT id, unit_id AS "unitId" FROM core.product_registrations WHERE verification = 'pending' AND claimed_order_no IS NOT NULL ORDER BY registered_at, id LIMIT 200`,
  );
  for (const { id, unitId } of rows) {
    const done = await withActor(SYSTEM, async (c): Promise<keyof typeof sum | null> => {
      const [unit] = (await c.query<Unit & { mgmtNo: string }>(`SELECT ${UNIT}, mgmt_no AS "mgmtNo" FROM core.units WHERE id = $1 FOR UPDATE`, [unitId])).rows;
      const [r] = (
        await c.query<{ orderNo: string; at: Date; customerId: number }>(
          `SELECT claimed_order_no AS "orderNo", registered_at AS at, customer_id AS "customerId" FROM core.product_registrations WHERE id = $1 AND verification = 'pending'`,
          [id],
        )
      ).rows;
      const opened = await openedOn(c);
      if (!r || !opened) return null; // 読んでからここまでの間に決まった
      const link = await linkOf(c, unitId);
      const match = await matchFba(c, unit, link, r.orderNo);
      const ref = `registration:${id}`;
      if (match.kind === "wait") {
        if (now.getTime() - r.at.getTime() > WAIT_DAYS * 86_400_000) {
          await notifyOnce(
            c,
            ref,
            `製品登録の注文番号を確かめられません（${unit.mgmtNo}）`,
            `お客様が入れた注文番号 ${r.orderNo} の、FBA の発送の記録が${WAIT_DAYS}日たっても届きません。セラーセントラルで注文を確かめてください。出品（セラー SKU）が機種に結びついていないときは、「設定 → Amazon の出品」で結びつけると自動で進みます。`,
            "support",
          );
        }
        return "waiting";
      }
      const hit = match.kind === "ok" && todayJst(r.at) <= registrationDeadline(match.shippedOn, opened) ? match : null;
      if (hit) {
        const orderId = link?.orderId ?? (await linkFba(c, unit, r.orderNo, hit.qty));
        await c.query(`UPDATE core.product_registrations SET verification = 'verified', order_id = $2 WHERE id = $1`, [id, orderId]);
        await closeRequests(c, unitId, r.customerId);
      } else {
        await c.query(`UPDATE core.product_registrations SET verification = 'failed', verification_note = $2 WHERE id = $1`, [
          id,
          match.kind === "ok" ? "登録の期限（出荷日から1か月）を過ぎていた" : "注文番号・機種・台数のどれかが、発送の記録と合わなかった",
        ]);
      }
      const task = await findOpenTask(c, "system", ref);
      if (task) await completeTask(c, SYSTEM, task.id, "発送の記録が届いて、登録の結果が決まった");
      return hit ? "registered" : "failed";
    });
    if (done) sum[done] += 1;
  }
  return sum;
}
