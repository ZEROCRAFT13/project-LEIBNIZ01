import "server-only";
import type { PoolClient } from "pg";
import { normalizeSearch } from "@/lib/codes";
import { query, withActor, type Actor } from "@/lib/db";
import { isTracking, normalizeTracking } from "@/lib/fba-calc";
import { carrierLabel } from "@/lib/labels";
import { parseProductSerial } from "@/lib/product-page-calc";
import { parseAmount, parseText, repairSteps, STALL_DAYS, SYMPTOMS, type Coverage, type RepairState, type RepairStatus, type RepairStep } from "@/lib/repair-calc";
import { completeTask, createTask, findOpenTask } from "@/lib/tasks";

// 修理の受付から返送まで（仕様書 F3・F4）。
//   ・状態を進めるのは、人（代表・サポート担当）かお客様の操作だけ。順番の決まりは repair-calc の repairSteps
//   ・お客様の書いた文・名前・住所は、ここに置かない（製品のページの会話と pii に置く）
//   ・customerId は本人確認の済んだログインから、unitId は製品シリアルの合った個体から、呼ぶ側で決めて渡す

const SYSTEM = { kind: "system" } as const;
type User = Extract<Actor, { kind: "user" }>;
type R = { ok: boolean; message: string };
const no = (message: string): R => ({ ok: false, message });
const STALE = no("状態が変わっています。画面を読み直してください。");

const STATE = `t.status, t.coverage, t.estimate_approved_at IS NOT NULL AS approved, t.estimate_declined_at IS NOT NULL AS declined, t.payment_confirmed_at IS NOT NULL AS paid`;
type Locked = RepairState & { id: number; unitId: number; customerId: number | null; amount: number | null; repairedBy: number | null };

async function lock(c: PoolClient, where: string, params: unknown[]): Promise<Locked | null> {
  const r = await c.query<Locked>(
    `SELECT t.id, t.unit_id AS "unitId", t.customer_id AS "customerId", t.estimate_amount::float8 AS amount, t.repaired_by AS "repairedBy", ${STATE} FROM core.repair_tickets t WHERE ${where} FOR UPDATE`,
    params,
  );
  return r.rows[0] ?? null;
}

/** 状態を変えて、日時を残す。列の名前は、このファイルに書いたものだけを渡す */
async function move(c: PoolClient, id: number, to: RepairStatus | null, set: Record<string, unknown> = {}): Promise<void> {
  const cols = Object.keys(set);
  await c.query(
    `UPDATE core.repair_tickets SET ${[...cols.map((k, i) => `${k} = $${i + 3}`), "status = coalesce($2, status)", "status_changed_at = now()"].join(", ")} WHERE id = $1`,
    [id, to, ...Object.values(set)],
  );
}

const TASKS = ["repair", "repair-reply", "repair-stalled"] as const;
async function todo(c: PoolClient, actor: Actor, kind: (typeof TASKS)[number], id: number, title: string) {
  if (actor.kind === "ai" || (await findOpenTask(c, "system", `${kind}:${id}`))) return;
  await createTask(c, actor, { title, description: "「修理」の画面で進めます。", roleCode: "support", sourceKind: "system", sourceRef: `${kind}:${id}` });
}
async function closeTodos(c: PoolClient, actor: Actor, id: number) {
  if (actor.kind === "ai") return;
  for (const kind of TASKS) {
    const t = await findOpenTask(c, "system", `${kind}:${id}`);
    if (t) await completeTask(c, actor, t.id, "修理の状態を進めた");
  }
}

const mgmtNoOf = async (c: PoolClient, unitId: number) => (await c.query<{ no: string }>(`SELECT mgmt_no AS no FROM core.units WHERE id = $1`, [unitId])).rows[0].no;
const openTicket = (c: PoolClient, unitId: number) => lock(c, `t.unit_id = $1 AND t.status NOT IN ('returned', 'cancelled')`, [unitId]);

// ---------- お客様 ----------

/** お客様が申し込めるか。申し込めない理由があれば返す */
export async function repairRefusal(customerId: number, unitId: number): Promise<string | null> {
  const [u] = await query<{ shipped: boolean; open: boolean; mine: boolean; today: number }>(
    `SELECT u.shipped_at IS NOT NULL AND u.asset_class = 'product' AND u.status NOT IN ('returned', 'scrapped') AS shipped, t.id IS NOT NULL AS open, coalesce(t.customer_id = $2, false) AS mine,
            (SELECT count(*)::int FROM core.repair_tickets x WHERE x.customer_id = $2 AND x.requested_on_page AND x.received_at > now() - interval '1 day') AS today
       FROM core.units u LEFT JOIN core.repair_tickets t ON t.unit_id = u.id AND t.status NOT IN ('returned', 'cancelled') WHERE u.id = $1`,
    [unitId, customerId],
  );
  if (!u?.shipped) return "この製品は、このページから修理を申し込めません。お問い合わせからご相談ください。";
  if (u.open) return u.mine ? "この製品の修理は、もう受け付けています。" : "この製品は、いまこのページから申し込めません。お問い合わせからご相談ください。";
  return u.today >= 5 ? "今日はこれ以上申し込めません。明日、もう一度お試しください。" : null;
}

/** お客様の申し込み。くわしい様子は、先に製品のページの会話（conversationId）に入れておく */
export async function requestRepair(customerId: number, unitId: number, rawSymptom: unknown, conversationId: number): Promise<R> {
  const symptom = SYMPTOMS.find((s) => s === rawSymptom);
  if (!symptom) return no("症状を選んでください。");
  return withActor(SYSTEM, async (c) => {
    await c.query(`SELECT id FROM core.units WHERE id = $1 FOR UPDATE`, [unitId]);
    if (await openTicket(c, unitId)) return no("この製品の修理は、もう受け付けています。");
    const [t] = (
      await c.query<{ id: number }>(
        `INSERT INTO core.repair_tickets (unit_id, conversation_id, customer_id, symptom, requested_on_page) VALUES ($1, $2, $3, $4, true) RETURNING id`,
        [unitId, conversationId, customerId, symptom],
      )
    ).rows;
    await todo(c, SYSTEM, "repair", t.id, `修理の申し込みを確かめる（${await mgmtNoOf(c, unitId)}）`);
    return { ok: true, message: "修理のお申し込みを受けました。" };
  });
}

export type MyRepair = RepairState & {
  symptom: string;
  receivedAt: Date;
  instructions: string | null;
  amount: number | null;
  estimate: string | null;
  result: string | null;
  carrier: string | null;
  trackingNo: string | null;
  returnedAt: Date | null;
};

/** この人の、この個体の、いちばん新しい修理。ほかの人の修理は返さない */
export async function myRepair(customerId: number, unitId: number): Promise<MyRepair | null> {
  const [r] = await query<MyRepair>(
    `SELECT ${STATE}, t.symptom, t.received_at AS "receivedAt", t.instructions, t.estimate_amount::float8 AS amount, t.estimate_detail AS estimate, t.result_note AS result, t.carrier, t.tracking_no AS "trackingNo", t.returned_at AS "returnedAt"
       FROM core.repair_tickets t WHERE t.unit_id = $1 AND t.customer_id = $2 ORDER BY t.received_at DESC, t.id DESC LIMIT 1`,
    [unitId, customerId],
  );
  return r ?? null;
}

/** 見積への返事。画面で見ていた金額が、いまの見積と同じときだけ受ける */
export async function answerEstimate(customerId: number, unitId: number, agree: boolean, seenAmount: unknown): Promise<R> {
  return withActor(SYSTEM, async (c) => {
    const t = await openTicket(c, unitId);
    if (!t || t.customerId !== customerId || !repairSteps(t).includes("agree")) return STALE;
    if (t.amount !== seenAmount) return no("お見積もりが変わりました。ページを開き直して、もう一度ご確認ください。");
    await move(c, t.id, agree ? null : "inspecting", { [agree ? "estimate_approved_at" : "estimate_declined_at"]: new Date() });
    await closeTodos(c, SYSTEM, t.id);
    await todo(c, SYSTEM, "repair-reply", t.id, `見積の返事が届きました：${agree ? "修理する（入金を確かめる）" : "修理しない（返送する）"}（${await mgmtNoOf(c, unitId)}）`);
    return { ok: true, message: agree ? "修理のご依頼を受けました。" : "修理をせずに、お返しします。" };
  });
}

/** 製品が届く前なら、お客様も取り消せる */
export async function cancelMyRepair(customerId: number, unitId: number): Promise<R> {
  return withActor(SYSTEM, async (c) => {
    const t = await openTicket(c, unitId);
    if (!t || t.customerId !== customerId || !repairSteps(t).includes("cancel")) return STALE;
    await move(c, t.id, "cancelled", { note: "お客様がページで取り消した" });
    await closeTodos(c, SYSTEM, t.id);
    return { ok: true, message: "お申し込みを取り消しました。" };
  });
}

// ---------- 社内 ----------

/** 電話やメールで受けた修理を、人が登録する。登録済みのお客様がいれば、その人のページにも出る */
export async function createRepair(actor: User, rawCode: unknown, rawSymptom: unknown): Promise<R & { id?: number }> {
  const code = typeof rawCode === "string" ? rawCode : "";
  const symptom = parseText(rawSymptom, 200);
  if (!symptom) return no("症状を、200文字までで書いてください。");
  return withActor(actor, async (c) => {
    const [u] = (await c.query<{ id: number }>(`SELECT id FROM core.units WHERE (mgmt_no = $1 OR product_serial = $2) AND asset_class = 'product' AND shipped_at IS NOT NULL FOR UPDATE`, [normalizeSearch(code), parseProductSerial(code)])).rows;
    if (!u) return no("出荷した製品の中に、その管理番号・製品シリアルがありません。");
    if (await openTicket(c, u.id)) return no("この製品の修理は、もう受け付けています。");
    const [t] = (
      await c.query<{ id: number }>(
        `INSERT INTO core.repair_tickets (unit_id, symptom, customer_id)
         VALUES ($1, $2, (SELECT customer_id FROM core.product_registrations WHERE unit_id = $1 AND verification IN ('verified', 'not_required'))) RETURNING id`,
        [u.id, symptom],
      )
    ).rows;
    return { ok: true, message: "修理を登録しました。", id: t.id };
  });
}

export type StepInput = Record<string, unknown>;

/** 人が、修理を1つ先に進める */
export async function stepRepair(actor: User, id: number, step: RepairStep, i: StepInput = {}): Promise<R> {
  return withActor(actor, async (c) => {
    const t = await lock(c, `t.id = $1`, [id]);
    if (!t || !repairSteps(t).includes(step)) return STALE;
    const r = await apply(c, t, step, i);
    if (!r.ok) return r;
    await closeTodos(c, actor, id);
    // 申し込みに書かれた様子は、受付を決めたら返事が済んだことにする（そのあとに届いたお問い合わせは、返信待ちのまま）
    if (step === "accept" || step === "cancel") {
      await c.query(
        `UPDATE core.conversations cv SET status = 'waiting_customer', reply_due_at = NULL FROM core.repair_tickets t
          WHERE t.id = $1 AND t.requested_on_page AND cv.id = t.conversation_id AND cv.status = 'needs_reply' AND cv.last_inbound_at <= t.received_at`,
        [id],
      );
    }
    return r;
  });
}

const FREE = ["warranty", "goodwill"];
const userExists = async (c: PoolClient, id: number) => Number.isSafeInteger(id) && ((await c.query(`SELECT 1 FROM core.users WHERE id = $1 AND active`, [id])).rowCount ?? 0) > 0;

async function apply(c: PoolClient, t: Locked, step: RepairStep, i: StepInput): Promise<R> {
  const done = async (to: RepairStatus | null, set: Record<string, unknown>, message: string): Promise<R> => {
    await move(c, t.id, to, set);
    return { ok: true, message };
  };
  switch (step) {
    case "accept": {
      const coverage = String(i.coverage) as Coverage;
      if (coverage !== "paid" && !FREE.includes(coverage)) return no("無償か有償かの見込みを選んでください。");
      const instructions = parseText(i.instructions, 2000);
      return instructions ? done("awaiting_arrival", { coverage, instructions }, "受付を認めました。") : no("送り先と送り方の案内を、2000文字までで書いてください。");
    }
    case "arrive": {
      if (normalizeSearch(String(i.code ?? "")) !== (await mgmtNoOf(c, t.unitId))) return no("管理番号が、この修理の製品とちがいます。本体のシールを読んでください。");
      const [u] = (await c.query<{ status: string }>(`SELECT status FROM core.units WHERE id = $1 FOR UPDATE`, [t.unitId])).rows;
      await c.query(`UPDATE core.units SET status = 'in_repair' WHERE id = $1`, [t.unitId]);
      return done("diagnosing", { arrived_at: new Date(), unit_status_before: u.status === "in_repair" ? "shipped" : u.status }, "到着を記録しました。");
    }
    case "estimate": {
      const amount = parseAmount(i.amount);
      const detail = parseText(i.detail, 2000);
      if (!amount) return no("金額（税込）を、1円以上の整数で入れてください。");
      return detail ? done("awaiting_reply", { coverage: "paid", estimate_amount: amount, estimate_detail: detail }, "見積をお客様のページに出しました。") : no("修理の内容と振込先を、2000文字までで書いてください。");
    }
    case "agree":
    case "decline": {
      const note = parseText(i.note, 500);
      if (!note) return no("何で返事を確かめたかを書いてください（例：12/31 のメール）。");
      return step === "agree" ? done(null, { estimate_approved_at: new Date(), reply_note: note }, "同意を記録しました。") : done("inspecting", { estimate_declined_at: new Date(), reply_note: note }, "断りを記録しました。返送してください。");
    }
    case "payment":
      return done(null, { payment_confirmed_at: new Date() }, "入金を確かめたことを記録しました。");
    case "start": {
      if (t.status !== "diagnosing") return done("repairing", {}, "修理を始めました。");
      return FREE.includes(String(i.coverage)) ? done("repairing", { coverage: i.coverage }, "修理を始めました。") : no("無償で直す理由（保証内・無償対応）を選んでください。有償なら、見積を出してください。");
    }
    case "waitParts":
      return done("waiting_parts", {}, "部品待ちにしました。");
    case "finish": {
      const result = parseText(i.result, 2000);
      const by = Number(i.repairedBy);
      if (!result) return no("直した内容を、2000文字までで書いてください（お客様に見えます）。");
      return (await userExists(c, by)) ? done("inspecting", { repaired_by: by, result_note: result, inspected_by: null }, "修理が終わりました。別の人が検品してください。") : no("修理した人を選んでください。");
    }
    case "rework":
      return done("repairing", {}, "修理に戻しました。");
    case "ship": {
      const by = Number(i.inspectedBy);
      const carrier = String(i.carrier ?? "");
      const tracking = normalizeTracking(String(i.trackingNo ?? ""));
      if (!(await userExists(c, by))) return no("検品した人を選んでください。");
      if (by === t.repairedBy) return no("検品は、修理した人とは別の人が行ってください。");
      if (!(carrier in carrierLabel)) return no("運送会社を選んでください。");
      if (!isTracking(tracking)) return no("送り状番号は、数字とハイフンで6〜30文字です。");
      await c.query(`UPDATE core.units u SET status = coalesce(t.unit_status_before, 'shipped') FROM core.repair_tickets t WHERE t.id = $1 AND u.id = t.unit_id AND u.status = 'in_repair'`, [t.id]);
      return done("returned", { inspected_by: by, carrier, tracking_no: tracking, returned_at: new Date() }, "返送を記録しました。");
    }
    case "cancel": {
      const note = parseText(i.note, 500);
      return note ? done("cancelled", { note }, "取り消しました。") : no("取り消す理由を書いてください（お客様には見えません）。");
    }
  }
}

/** 毎日1回：到着・見積の返事・入金を長く待っている修理を、ToDo で知らせる（お客様には何も送らない） */
export async function checkStalledRepairs(): Promise<number> {
  return withActor(SYSTEM, async (c) => {
    const { rows } = await c.query<{ id: number; no: string }>(
      `SELECT t.id, u.mgmt_no AS no FROM core.repair_tickets t JOIN core.units u ON u.id = t.unit_id
        WHERE t.status IN ('awaiting_arrival', 'awaiting_reply') AND t.status_changed_at < now() - make_interval(days => $1)
          AND NOT EXISTS (SELECT 1 FROM core.tasks k WHERE k.source_kind = 'system' AND k.source_ref = 'repair-stalled:' || t.id AND k.created_at > t.status_changed_at)`,
      [STALL_DAYS],
    );
    for (const r of rows) await todo(c, SYSTEM, "repair-stalled", r.id, `修理が${STALL_DAYS}日以上止まっています。お客様に確かめる（${r.no}）`);
    return rows.length;
  });
}

export type RepairRow = RepairState & {
  id: number;
  mgmtNo: string;
  productName: string;
  symptom: string;
  customerId: number | null;
  conversationId: number | null;
  onPage: boolean;
  receivedAt: Date;
  changedAt: Date;
  /** お客様への発送日と、保証の終わり（分からなければ null） */
  warrantyStart: string | null;
  warrantyEnd: string | null;
  instructions: string | null;
  amount: number | null;
  estimate: string | null;
  replyNote: string | null;
  repairedBy: number | null;
  result: string | null;
  carrier: string | null;
  trackingNo: string | null;
  returnedAt: Date | null;
  note: string | null;
};

/** 進んでいる修理（古い順）か、終わった修理（新しい30件） */
export async function listRepairs(kind: "open" | "closed"): Promise<RepairRow[]> {
  return query<RepairRow>(
    `SELECT t.id, ${STATE}, u.mgmt_no AS "mgmtNo", s.name AS "productName", t.symptom, t.customer_id AS "customerId", t.conversation_id AS "conversationId", t.requested_on_page AS "onPage",
            t.received_at AS "receivedAt", t.status_changed_at AS "changedAt", w.warranty_start AS "warrantyStart", w.warranty_end AS "warrantyEnd", t.instructions, t.estimate_amount::float8 AS amount,
            t.estimate_detail AS estimate, t.reply_note AS "replyNote", t.repaired_by AS "repairedBy", t.result_note AS result, t.carrier, t.tracking_no AS "trackingNo", t.returned_at AS "returnedAt", t.note
       FROM core.repair_tickets t JOIN core.units u ON u.id = t.unit_id JOIN core.skus s ON s.id = u.sku_id JOIN core.v_unit_warranty w ON w.unit_id = u.id
      WHERE (t.status IN ('returned', 'cancelled')) = ($1 = 'closed')
      ORDER BY CASE WHEN $1 = 'closed' THEN t.status_changed_at END DESC, t.received_at, t.id LIMIT CASE WHEN $1 = 'closed' THEN 30 ELSE 200 END`,
    [kind],
  );
}

export async function countOpenRepairs(): Promise<number> {
  return (await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.repair_tickets WHERE status NOT IN ('returned', 'cancelled')`))[0].n;
}

/** 入力欄の初めの値：前に使った案内と、修理・検品をした人の候補 */
export async function repairDefaults(): Promise<{ instructions: string | null; staff: { id: number; name: string }[] }> {
  const [[last], staff] = await Promise.all([
    query<{ v: string }>(`SELECT instructions AS v FROM core.repair_tickets WHERE instructions IS NOT NULL ORDER BY id DESC LIMIT 1`),
    query<{ id: number; name: string }>(`SELECT id, display_name AS name FROM core.users WHERE active ORDER BY id`),
  ]);
  return { instructions: last?.v ?? null, staff };
}
