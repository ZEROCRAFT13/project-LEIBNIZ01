import "server-only";
import type { PoolClient } from "pg";
import { isMgmtNo } from "@/lib/codes";
import { query, withActor, type Actor } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { parseProductSerial } from "@/lib/product-page-calc";
import { linkFba, linkOf, matchFba, openedOn, saveRegistration, UNIT, type Unit } from "@/lib/registration";
import { parseOrderNo, registrationDeadline, REQUEST_REASONS, type RequestReason } from "@/lib/registration-calc";
import { completeTask, createTask, findOpenTask } from "@/lib/tasks";

// 人が確かめる製品登録（仕様書 F4）：ギフトなどで注文番号が分からない・シールに製品シリアルがない・譲り受けた。
//   ・customerId は、本人確認の済んだログインから渡す。画面から来た値を使わない
//   ・人が認めるまで、登録も保証の延長もしない。期限は申し込んだ日で決める
//   ・前に登録した人のことは、申し込んだ人に何も返さない

const SYSTEM = { kind: "system" } as const;
/** 1人が1日に申し込める数 */
const PER_DAY = 5;
/** 製品シリアルの入っていないシールを貼って出した個体（0095 より前のシール） */
export const OLD_LABEL = `(u.shipped_at IS NOT NULL AND u.label_printed_at IS NOT NULL AND u.label_printed_serial IS DISTINCT FROM u.product_serial)`;
type R = { ok: boolean; message: string };

/** 製品シリアルなしで申し込める個体。そうでなければ null */
export async function oldLabelUnitId(rawMgmtNo: unknown): Promise<number | null> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  if (!isMgmtNo(no)) return null;
  const [u] = await query<{ id: number }>(`SELECT u.id FROM core.units u WHERE u.mgmt_no = $1 AND u.asset_class = 'product' AND ${OLD_LABEL}`, [no]);
  return u?.id ?? null;
}

/** お客様の申し込みを受けて、確かめる ToDo を作る。serial が null なら、古いシールの個体だけ */
export async function requestRegistration(customerId: number, rawMgmtNo: unknown, rawSerial: unknown, rawReason: unknown, rawOrderNo: unknown): Promise<R> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  const serial = parseProductSerial(rawSerial);
  const reason = REQUEST_REASONS.find((x) => x === rawReason);
  const orderNo = parseOrderNo(rawOrderNo);
  if (!isMgmtNo(no) || (rawSerial !== null && !serial)) return { ok: false, message: "製品シリアルが合いません。ページを開き直してください。" };
  if (!reason) return { ok: false, message: "理由を選んでください。" };
  if (!orderNo && typeof rawOrderNo === "string" && rawOrderNo.trim() !== "") return { ok: false, message: "注文番号は、3桁-7桁-7桁の数字で入れてください。分からなければ空にしてください。" };
  return withActor(SYSTEM, async (c) => {
    const opened = await openedOn(c);
    if (!opened || todayJst() < opened) return { ok: false, message: "いまは製品登録を受け付けていません。" };
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('registration:' || $1))`, [customerId]);
    const [u] = (
      await c.query<{ id: number }>(
        `SELECT u.id FROM core.units u WHERE u.mgmt_no = $1 AND u.asset_class = 'product' AND u.shipped_at IS NOT NULL
            AND CASE WHEN $2::text IS NULL THEN ${OLD_LABEL} ELSE u.product_serial = $2 END FOR UPDATE`,
        [no, serial],
      )
    ).rows;
    if (!u) return { ok: false, message: "この製品は、まだ登録できません。" };
    const [had] = (
      await c.query<{ mine: boolean; open: boolean; today: number }>(
        `SELECT EXISTS (SELECT 1 FROM core.product_registrations WHERE unit_id = $1 AND customer_id = $2 AND verification IN ('verified', 'not_required')) AS mine,
                EXISTS (SELECT 1 FROM core.registration_requests WHERE unit_id = $1 AND customer_id = $2 AND status = 'open') AS open,
                (SELECT count(*) FROM core.registration_requests WHERE customer_id = $2 AND created_at > now() - interval '1 day') AS today`,
        [u.id, customerId],
      )
    ).rows;
    if (had.mine) return { ok: true, message: "もう登録されています。" };
    if (had.open) return { ok: true, message: "申し込みを受けています。" };
    if (had.today >= PER_DAY) return { ok: false, message: "今日はこれ以上申し込めません。明日、もう一度お試しください。" };
    const [q] = (
      await c.query<{ id: number }>(`INSERT INTO core.registration_requests (unit_id, customer_id, reason, order_no) VALUES ($1, $2, $3, $4) RETURNING id`, [u.id, customerId, reason, orderNo])
    ).rows;
    await createTask(c, SYSTEM, {
      title: `製品登録の申し込みを確かめる（${no}）`,
      description: "メニューの「製品登録」で、内容を確かめて、認めるか断るかを決めてください。",
      roleCode: "support",
      sourceKind: "system",
      sourceRef: `registration-request:${q.id}`,
    });
    return { ok: true, message: "申し込みを受けました。" };
  });
}

export type MyStatus = {
  /** 確認の済んだ登録が、この人のもの */
  mine: boolean;
  /** この人の、いちばん新しい申し込み */
  request: "none" | "open" | "rejected";
};

/** ログインしているお客様から見た、この個体の登録と申し込みの様子（ほかの人のことは返さない） */
export async function myStatus(customerId: number, unitId: number): Promise<MyStatus> {
  const [r] = await query<{ mine: boolean; request: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM core.product_registrations WHERE unit_id = $2 AND customer_id = $1 AND verification IN ('verified', 'not_required')) AS mine,
            (SELECT status FROM core.registration_requests WHERE unit_id = $2 AND customer_id = $1 ORDER BY id DESC LIMIT 1) AS request`,
    [customerId, unitId],
  );
  return { mine: r.mine, request: r.request === "open" || r.request === "rejected" ? r.request : "none" };
}

/** 登録した本人が、製品シリアルなしで開くとき（古いシールの方）。本人のものでなければ null */
export async function myUnitId(customerId: number, rawMgmtNo: unknown): Promise<number | null> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  if (!isMgmtNo(no)) return null;
  const [u] = await query<{ id: number }>(
    `SELECT u.id FROM core.units u JOIN core.product_registrations r ON r.unit_id = u.id
      WHERE u.mgmt_no = $2 AND r.customer_id = $1 AND r.verification IN ('verified', 'not_required')`,
    [customerId, no],
  );
  return u?.id ?? null;
}

export type OpenRequest = {
  id: number;
  customerId: number;
  mgmtNo: string;
  productName: string;
  reason: RequestReason;
  orderNo: string | null;
  createdAt: Date;
  /** 前の人の登録がある。認めると、登録がこの人に移る */
  registeredByOther: boolean;
  oldLabel: boolean;
  /** 結びついている注文（自社出荷か、前に確かめた FBA の注文） */
  linkedOrderNo: string | null;
  /** 分かっていれば、お客様への発送日 */
  shippedOn: string | null;
};

export async function listOpenRequests(): Promise<OpenRequest[]> {
  return query<OpenRequest>(
    `SELECT q.id, q.customer_id AS "customerId", u.mgmt_no AS "mgmtNo", s.name AS "productName", q.reason, q.order_no AS "orderNo", q.created_at AS "createdAt",
            EXISTS (SELECT 1 FROM core.product_registrations r WHERE r.unit_id = u.id AND r.customer_id <> q.customer_id AND r.verification <> 'failed') AS "registeredByOther",
            ${OLD_LABEL} AS "oldLabel", o.external_order_no AS "linkedOrderNo", w.warranty_start AS "shippedOn"
       FROM core.registration_requests q JOIN core.units u ON u.id = q.unit_id JOIN core.skus s ON s.id = u.sku_id JOIN core.v_unit_warranty w ON w.unit_id = u.id
       LEFT JOIN core.order_units ou ON ou.unit_id = u.id AND ou.unlinked_at IS NULL LEFT JOIN core.orders o ON o.id = ou.order_id
      WHERE q.status = 'open' ORDER BY q.created_at, q.id LIMIT 200`,
  );
}

export type Decision = { approve: boolean; note: unknown; orderNo?: unknown; shipDate?: unknown };

/** 認めるか断る（人だけ）。認めるときは、注文番号か、確かめた発送日のどちらかで発送日を決める */
export async function decideRequest(actor: Extract<Actor, { kind: "user" }>, id: number, d: Decision): Promise<R> {
  const note = typeof d.note === "string" ? d.note.normalize("NFC").trim() : "";
  if (!note || note.length > 500) return { ok: false, message: "確かめたことを、500文字までで書いてください。" };
  return withActor(actor, async (c) => {
    const [q] = (
      await c.query<{ unitId: number; customerId: number; at: Date }>(
        `SELECT unit_id AS "unitId", customer_id AS "customerId", created_at AS at FROM core.registration_requests WHERE id = $1 AND status = 'open'`,
        [id],
      )
    ).rows;
    if (!q) return { ok: false, message: "この申し込みは、もう決まっています。" };
    const [unit] = (await c.query<Unit>(`SELECT ${UNIT} FROM core.units WHERE id = $1 FOR UPDATE`, [q.unitId])).rows;
    const mark = async (status: "approved" | "rejected") => {
      const r = await c.query(
        `UPDATE core.registration_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 AND status = 'open'`,
        [id, status, actor.userId, note],
      );
      if (r.rowCount !== 1) return false; // 待っている間に、ほかの人が決めた
      const task = await findOpenTask(c, "system", `registration-request:${id}`);
      if (task) await completeTask(c, actor, task.id, status === "approved" ? "認めた" : "断った");
      return true;
    };
    const GONE = { ok: false, message: "この申し込みは、もう決まっています。" };
    if (!d.approve) return (await mark("rejected")) ? { ok: true, message: "断りました。" } : GONE;

    const [other] = (
      await c.query<{ id: number }>(
        `SELECT id FROM core.product_registrations WHERE unit_id = $1 AND customer_id <> $2 AND verification IN ('verified', 'not_required')`,
        [q.unitId, q.customerId],
      )
    ).rows;
    if (other) {
      // 譲り受けた：延びた保証はそのまま、登録した人だけを替える
      if (!(await mark("approved"))) return GONE;
      await c.query(`UPDATE core.product_registrations SET customer_id = $2, verification_note = $3 WHERE id = $1`, [other.id, q.customerId, note]);
      return { ok: true, message: "登録を、申し込んだ方に移しました。" };
    }
    const found = await shipping(c, unit, d, q.at);
    if (!found.ok) return found;
    const opened = await openedOn(c);
    if (!opened) return { ok: false, message: "製品登録の受付が止まっています。「設定 → 保証」で受付を始める日を入れてください。" };
    const deadline = registrationDeadline(found.shippedOn, opened);
    if (todayJst(q.at) > deadline) return { ok: false, message: `登録の期限（${deadline}）を過ぎてからの申し込みなので、認められません。` };
    if (!(await mark("approved"))) return GONE;
    const orderId = found.linkOrderNo ? await linkFba(c, unit, found.linkOrderNo, found.qty) : found.orderId;
    await saveRegistration(c, { unitId: unit.id, customerId: q.customerId, appliedAt: q.at, verification: "verified", orderId, orderNo: found.linkOrderNo, note, shipDate: found.shipDate });
    return { ok: true, message: "登録を認めました。保証が延びています。" };
  });
}

type Shipping = { ok: true; shippedOn: string; orderId: number | null; linkOrderNo: string | null; qty: number; shipDate: string | null };

/** お客様への発送日を決める：結びついている注文 → 入れた注文番号 → 人が確かめた発送日 */
async function shipping(c: PoolClient, unit: Unit, d: Decision, appliedAt: Date): Promise<Shipping | { ok: false; message: string }> {
  const link = await linkOf(c, unit.id);
  if (unit.status === "returned" || unit.status === "scrapped" || link?.status === "returned" || link?.status === "cancelled") {
    return { ok: false, message: "返品か取り消しになった製品なので、認められません。" };
  }
  const base = { ok: true as const, orderId: link?.orderId ?? null, linkOrderNo: null, qty: 0, shipDate: null };
  if (unit.destination !== "fba" && unit.shippedAt) return { ...base, shippedOn: todayJst(unit.shippedAt) };
  const typed = typeof d.orderNo === "string" ? d.orderNo.trim() : "";
  const orderNo = typed ? parseOrderNo(typed) : (link?.orderNo ?? null);
  if (typed && !orderNo) return { ok: false, message: "注文番号は、3桁-7桁-7桁の数字で入れてください。" };
  if (orderNo) {
    const m = await matchFba(c, unit, link, orderNo);
    if (m.kind === "ok") return { ...base, shippedOn: m.shippedOn, linkOrderNo: link ? null : orderNo, qty: m.qty };
    if (m.kind === "mismatch") return { ok: false, message: "この注文番号は、機種か台数が Amazon の発送の記録と合いません。" };
    if (!d.shipDate) return { ok: false, message: "この注文の発送の記録が、まだ届いていません。届くのを待つか、確かめた発送日を入れてください。" };
  }
  const day = typeof d.shipDate === "string" ? d.shipDate : "";
  const t = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
  if (!t || Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== day) return { ok: false, message: "注文番号か、確かめた発送日を入れてください。" };
  if (day > todayJst(appliedAt) || (unit.shippedAt && day < todayJst(unit.shippedAt))) {
    return { ok: false, message: "発送日は、FBA の倉庫に送った日から、申し込んだ日までの間で入れてください。" };
  }
  return { ...base, shippedOn: day, shipDate: day };
}

/** 確かめるのを待っている申し込みの数（メニューの印） */
export async function countOpenRequests(): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT count(*) AS n FROM core.registration_requests WHERE status = 'open'`);
  return r.n;
}
