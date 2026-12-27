import { cartonRange, type Invoice, type LedgerEntry, type OrderLine, type PackingRow, type ParsedDoc } from "@/lib/import-docs/parse";
import type { CostKind } from "@/lib/import-calc";
import { allocate } from "@/lib/purchase-calc";

// 読んだ書類を突き合わせて、便ごとの商品代と諸費用（円）を出す（仕様書 F7）。DB を使わないので、そのままテストできる。
//   1. インボイスの行 → 注文の商品：出荷リスト → 前に分かった申告単価 → 注文の単価・払った単価 → 注文ごとの合計、の順で探す
//   2. 元 → 円：両替した入金を古い順に使う。残高がマイナスの分は、次の入金（まだなければ最後の入金）のレート
//   3. 注文ごとに、返金を引いて実際に払った額を、商品 → 便の順に分ける。インボイスの単価は原価に使わない（払った額とちがうため）
//   決めきれないものは needsCheck・errors にして、人に選んでもらう。元は「分」、円は整数で計算する

export type Choices = {
  /** 「便の番号:行」→ 注文の商品（OrderLine.key） */
  rows?: Record<string, string>;
  /** 費用の取引番号 → 便の番号（"" はどの便にも入れない） */
  expenses?: Record<string, string>;
};
export type RowMatch = { id: string; name: string; qty: number; unitFen: number; key: string | null; how: "packing" | "price" | "group" | "choice" | null; needsCheck: boolean };
export type Good = { key: string; orderNo: string; itemId: string; qty: number; yen: number };
export type Cost = { kind: CostKind; note: string; fen: number; yen: number };
export type Shipment = { shipNo: string; via: "sea" | "ocs"; shippedOn: string | null; rows: RowMatch[]; goods: Good[]; costs: Cost[] };
export type Expense = { txnNo: string; at: string; note: string; fen: number; yen: number; shipNo: string | null; needsCheck: boolean };
export type Deposit = { txnNo: string; on: string; fen: number; rate: number; yen: number };
export type Pending = { key: string; orderNo: string; itemId: string; qty: number; yen: number };
export type Box = { volumeMl: number; weightG: number | null; shared: boolean };
export type Plan = {
  shipments: Shipment[];
  lines: OrderLine[];
  expenses: Expense[];
  deposits: Deposit[];
  /** 払ったが、この書類の便に入っていない商品 */
  pending: Pending[];
  /** 商品ID → 1個分の箱（箱の表から） */
  boxes: Record<string, Box>;
  balanceFen: number | null;
  errors: string[];
  warnings: string[];
};

const cny = (fen: number) => `${(fen / 100).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}元`;
const PALLET = /パレット|ペレット|托盘|托盤|木架/;

/** 使った順に、入金（両替）の古い分から円にする。合計が両替した円とずれないよう、累計を丸めた差を1件ずつの額にする */
export function toYenFifo(deposits: { fen: number; rate: number }[], spends: number[]): { yen: number[]; overdrawnFen: number } {
  if (deposits.length === 0) throw new Error("入金がありません");
  const left = deposits.map((d) => d.fen);
  const last = deposits[deposits.length - 1].rate;
  let [i, cum, overdrawnFen] = [0, 0, 0]; // cum は 円 × 1,000,000
  const yen = spends.map((fen) => {
    const before = Math.round(cum / 1_000_000);
    let need = fen;
    while (need > 0 && i < left.length) {
      const use = Math.min(need, left[i]);
      cum += use * deposits[i].rate;
      left[i] -= use;
      need -= use;
      if (left[i] === 0) i++;
    }
    cum += need * last;
    overdrawnFen += need;
    if (!Number.isSafeInteger(cum)) throw new Error("金額が大きすぎます");
    return Math.round(cum / 1_000_000) - before;
  });
  return { yen, overdrawnFen };
}

const flat = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase();

/** 便ごとに、インボイスの行と注文の商品を結ぶ */
function matchRows(invoices: Invoice[], packing: PackingRow[][], orders: OrderLine[], paidGoods: Map<string, number>, choices: Choices, errors: string[]) {
  const left = new Map(orders.map((o) => [o.key, o.qty]));
  const declared = new Map<string, number>();
  const out = invoices.map((inv) =>
    inv.rows.map((r, i): RowMatch => ({ id: `${inv.shipNo}:${i}`, name: r.name, qty: r.qty, unitFen: r.unitFen, key: null, how: null, needsCheck: false })),
  );
  const take = (m: RowMatch, o: OrderLine, how: RowMatch["how"], needsCheck = false) => {
    Object.assign(m, { key: o.key, how, needsCheck });
    left.set(o.key, left.get(o.key)! - m.qty);
    declared.set(o.key, m.unitFen);
  };
  const open = () => out.flat().filter((m) => m.key === null);
  const fits = (o: OrderLine, m: RowMatch) => left.get(o.key)! >= m.qty;

  // 人が選んだものが先
  for (const m of out.flat()) {
    const o = orders.find((x) => x.key === choices.rows?.[m.id]);
    if (o) take(m, o, "choice");
  }
  // 出荷リスト：行の数・個数・単価がすべて同じインボイスの便のもの
  for (const list of packing) {
    const at = invoices.findIndex((inv) => inv.rows.length === list.length && inv.rows.every((r, i) => r.qty === list[i].qty && r.unitFen === list[i].unitFen));
    if (at < 0) {
      errors.push("出荷リストと、行・個数・単価が同じインボイスがありません。同じ便のインボイスも一緒に入れてください。");
      continue;
    }
    for (const [i, p] of list.entries()) {
      const m = out[at][i];
      if (m.key !== null) continue;
      const same = orders.filter((o) => flat(o.name) === flat(p.name) && flat(o.spec) === flat(p.spec) && fits(o, m) && (!p.orderNo || p.orderNo === o.orderNo));
      if (same.length === 1) take(m, same[0], "packing");
    }
  }
  // 単価：ほかの便で分かった申告単価 → 注文の単価・払った単価
  const single = (o: OrderLine) => orders.filter((x) => x.orderNo === o.orderNo).length === 1;
  const byPrice = [
    (o: OrderLine, m: RowMatch) => declared.get(o.key) === m.unitFen,
    (o: OrderLine, m: RowMatch) => o.unitFen === m.unitFen || (single(o) && Math.round((paidGoods.get(o.orderNo) ?? 0) / o.qty) === m.unitFen),
  ];
  for (const rule of byPrice)
    for (const m of open()) {
      const hit = orders.filter((o) => fits(o, m) && rule(o, m));
      const rivals = open().filter((x) => x !== m && x.qty === m.qty && x.unitFen === m.unitFen);
      if (hit.length === 1 && rivals.length === 0) take(m, hit[0], "price");
    }
  // 注文ごとの合計：残りの商品と個数が同じで、申告の合計が払った商品代と同じ行の組。どの行がどの商品かは単価の高い順（人が確かめる）
  for (const orderNo of new Set(orders.map((o) => o.orderNo))) {
    const mine = orders.filter((o) => o.orderNo === orderNo);
    if (mine.some((o) => left.get(o.key) !== o.qty)) continue;
    for (const rows of out) {
      const free = rows.filter((m) => m.key === null);
      const runs = free.map((_, s) => free.slice(s, s + mine.length)).filter((g) => g.length === mine.length);
      const group = runs.filter(
        (g) =>
          g.reduce((a, m) => a + m.qty * m.unitFen, 0) === paidGoods.get(orderNo) &&
          g.map((m) => m.qty).sort((a, b) => a - b).join() === mine.map((o) => o.qty).sort((a, b) => a - b).join(),
      );
      if (group.length !== 1) continue;
      const g = [...group[0]].sort((a, b) => a.qty - b.qty || b.unitFen - a.unitFen);
      [...mine].sort((a, b) => a.qty - b.qty || b.unitFen - a.unitFen).forEach((o, i) => take(g[i], o, "group", true));
      break;
    }
  }
  for (const m of open()) errors.push(`便 ${m.id.split(":")[0]} の「${m.name}」${m.qty}個（${cny(m.unitFen)}）が、どの注文の商品か決められません。選んでください。`);
  for (const o of orders) if (left.get(o.key)! < 0) errors.push(`注文 ${o.orderNo} の「${o.nickname || o.name}」は${o.qty}個ですが、便に${o.qty - left.get(o.key)!}個入っています。選び直してください。`);
  return { matched: out, left, declared };
}

/** 箱の表から、商品1個分の容積と重さ。1つの箱にいくつもの商品があるときは、申告の金額の比で分ける（目安） */
function boxesOf(invoices: Invoice[], matched: RowMatch[][], itemOf: Map<string, string>): Record<string, Box> {
  const sum = new Map<string, { v: number; w: number; noWeight: boolean; qty: number; shared: boolean }>();
  for (const [k, inv] of invoices.entries()) {
    const groups = new Map<string, number[]>();
    inv.rows.forEach((r, i) => r.cartons && groups.set(r.cartons, [...(groups.get(r.cartons) ?? []), i]));
    for (const [label, idx] of groups) {
      const range = cartonRange(label);
      const nos = range ? Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i) : [];
      const boxes = nos.map((n) => inv.cartons.find((c) => c.from <= n && n <= c.to));
      if (boxes.length === 0 || boxes.some((b) => !b)) continue;
      const weights = idx.map((i) => inv.rows[i].qty * inv.rows[i].unitFen);
      const vols = allocate(boxes.reduce((a, b) => a + b!.volumeMl, 0), weights);
      const grams = allocate(boxes.reduce((a, b) => a + b!.weightG, 0), weights);
      idx.forEach((i, j) => {
        const item = itemOf.get(matched[k][i].key ?? "");
        if (!item) return;
        const s = sum.get(item) ?? { v: 0, w: 0, noWeight: false, qty: 0, shared: false };
        sum.set(item, {
          v: s.v + vols[j],
          w: s.w + grams[j],
          noWeight: s.noWeight || boxes.some((b) => b!.weightG === 0),
          qty: s.qty + inv.rows[i].qty,
          shared: s.shared || idx.length > 1,
        });
      });
    }
  }
  return Object.fromEntries(
    [...sum].map(([item, s]) => [
      item,
      { volumeMl: Math.max(1, Math.round(s.v / s.qty)), weightG: s.noWeight ? null : Math.max(1, Math.round(s.w / s.qty)), shared: s.shared },
    ]),
  );
}

export function buildPlan(docs: ParsedDoc[], choices: Choices = {}): Plan {
  const errors: string[] = [];
  const warnings: string[] = [];
  const plan: Plan = { shipments: [], lines: [], expenses: [], deposits: [], pending: [], boxes: {}, balanceFen: null, errors, warnings };
  // 同じ書類が2回入っていても、番号で1つにする
  const orders = [...new Map(docs.flatMap((d) => (d.kind === "orders" ? d.lines : [])).map((l) => [l.key, l])).values()].filter((l) => !l.cancelled);
  const ledger = [...new Map(docs.flatMap((d) => (d.kind === "ledger" ? d.entries : [])).map((e) => [e.txnNo, e])).values()].sort((a, b) =>
    a.at === b.at ? a.txnNo.localeCompare(b.txnNo) : a.at < b.at ? -1 : 1,
  );
  const invoices = [...new Map(docs.flatMap((d) => (d.kind === "invoice" ? [d.invoice] : [])).map((i) => [i.shipNo, i])).values()];
  if (orders.length === 0) errors.push("注文一覧（purchase_orders）がありません。");
  if (ledger.length === 0) errors.push("入出金明細がありません。");
  if (invoices.length === 0) errors.push("インボイスがありません。");
  if (errors.length > 0) return plan;
  plan.lines = orders;
  plan.balanceFen = ledger[ledger.length - 1].balanceFen;

  // ---- 入出金明細：残高の動き、両替した入金、注文ごとの支払い、費用 ----
  ledger.forEach((e, i) => {
    if (i > 0 && ledger[i - 1].balanceFen + e.fen !== e.balanceFen) errors.push(`入出金明細の残高が ${e.txnNo} でつながりません。期間が抜けていないか確かめてください。`);
  });
  const opening = ledger[0].balanceFen - ledger[0].fen;
  plan.deposits = ledger.flatMap((e) => (e.fen > 0 && e.rate !== null ? [{ txnNo: e.txnNo, on: e.at.slice(0, 10), fen: e.fen, rate: e.rate, yen: Math.round((e.fen * e.rate) / 1_000_000) }] : []));
  if (plan.deposits.length === 0) {
    errors.push("入出金明細に、円から両替した入金（1元 = ○円）がありません。入金した日を含む期間で出し直してください。");
    return plan;
  }
  if (opening !== 0) warnings.push(`入出金明細の始まりに、残高が ${cny(opening)} あります。この分は最初の入金のレートで計算しました。`);

  type Paid = { goods: number; ship: number; refundGoods: number; order: string };
  const paid = new Map<string, Paid>();
  const known = new Set(orders.map((o) => o.orderNo));
  type Spend = { fen: number; order?: string; expense?: LedgerEntry };
  const spends: Spend[] = [];
  for (const e of ledger) {
    if (e.fen > 0 && e.rate !== null) continue;
    if (!e.reason.startsWith("注文代金")) {
      if (e.fen < 0) spends.push({ fen: -e.fen, expense: e });
      else warnings.push(`入金 ${e.txnNo}（${e.reason || "理由なし"} ${cny(e.fen)}）は、注文にも両替にも結べないので、計算に入れていません。`);
      continue;
    }
    if (e.goodsFen === null || e.shipFen === null || e.goodsFen + e.shipFen !== Math.abs(e.fen)) {
      errors.push(`入出金明細の ${e.txnNo} の内訳（商品代金・中国国内送料）が、金額と合いません。`);
      continue;
    }
    let p = paid.get(e.ref);
    if (!p) {
      if (e.fen > 0) {
        warnings.push(`返金 ${e.txnNo}（${cny(e.fen)}）の注文 ${e.ref} の支払いが、入出金明細にありません。計算に入れていません。`);
        continue;
      }
      paid.set(e.ref, (p = { goods: 0, ship: 0, refundGoods: 0, order: e.ref }));
      spends.push({ fen: 0, order: e.ref }); // 額は返金まで引いてから入れる
      if (!known.has(e.ref)) warnings.push(`注文 ${e.ref} の支払いが、注文一覧にありません。`);
    }
    const sign = e.fen < 0 ? 1 : -1;
    p.goods += sign * e.goodsFen;
    p.ship += sign * e.shipFen;
    if (sign < 0) p.refundGoods += e.goodsFen;
  }
  for (const s of spends) if (s.order) s.fen = Math.max(0, paid.get(s.order)!.goods) + Math.max(0, paid.get(s.order)!.ship);
  for (const o of new Map(orders.map((x) => [x.orderNo, x])).values()) {
    const p = paid.get(o.orderNo);
    if (p && p.goods + p.ship !== o.netFen) warnings.push(`注文 ${o.orderNo} の純支出が、注文一覧（${cny(o.netFen)}）と入出金明細（${cny(p.goods + p.ship)}）でちがいます。入出金明細で計算しました。`);
  }
  const wallet = opening > 0 ? [{ fen: opening, rate: plan.deposits[0].rate }, ...plan.deposits] : plan.deposits;
  const conv = toYenFifo(wallet, spends.map((s) => s.fen));
  if (conv.overdrawnFen > 0)
    warnings.push(`預り金が ${cny(conv.overdrawnFen)} 足りていません。この分は最後の入金のレート（1元＝${plan.deposits[plan.deposits.length - 1].rate / 10000}円）で計算しました。次の入金のレートとは少しちがうことがあります。`);

  // ---- インボイスの行と注文の商品 ----
  const beforeRefund = new Map([...paid.values()].map((p) => [p.order, p.goods + p.refundGoods]));
  const { matched, left, declared } = matchRows(invoices, docs.flatMap((d) => (d.kind === "packing" ? [d.rows] : [])), orders, beforeRefund, choices, errors);
  const itemOf = new Map(orders.map((o) => [o.key, o.itemId]));
  plan.boxes = boxesOf(invoices, matched, itemOf);
  plan.shipments = invoices.map((inv, k) => ({ shipNo: inv.shipNo, via: inv.via, shippedOn: null, rows: matched[k], goods: [], costs: [] }));

  // ---- 注文の商品代と中国国内の送料を、商品 → 便に分ける ----
  const shipCosts = new Map<string, Cost>();
  for (const [n, s] of spends.entries()) {
    if (!s.order) continue;
    const p = paid.get(s.order)!;
    const mine = orders.filter((o) => o.orderNo === s.order);
    if (mine.length === 0) continue;
    const unshipped = (o: OrderLine) => Math.max(0, left.get(o.key)!);
    // 返金：届かなかった商品の額（注文のときの値引きの割合を掛ける）とほぼ同じなら、その商品の返金とみて、原価を割り当てない
    let refunded = false;
    if (p.refundGoods > 0) {
      const submitted = mine.reduce((a, o) => a + o.qty * o.unitFen, 0);
      const expect = submitted === 0 ? 0 : (mine.reduce((a, o) => a + unshipped(o) * o.unitFen, 0) * (p.goods + p.refundGoods)) / submitted;
      refunded = p.goods + p.ship === 0 || Math.abs(expect - p.refundGoods) <= Math.max(500, p.refundGoods * 0.05);
      const names = mine.filter((o) => unshipped(o) > 0).map((o) => `「${(o.nickname || o.spec || o.name).slice(0, 30)}」${unshipped(o)}個`);
      if (refunded && names.length > 0) warnings.push(`注文 ${s.order} の返金 ${cny(p.refundGoods)}（商品代）は、発送されなかった ${names.join("、")} の分とみて計算しました。`);
      if (!refunded) warnings.push(`注文 ${s.order} の返金 ${cny(p.refundGoods)}（商品代）が、発送されていない商品の額と合いません。返金を引いた額を、注文の全部の商品で分けました。`);
    }
    const count = (o: OrderLine) => (refunded ? o.qty - unshipped(o) : o.qty);
    // 比：申告の単価の合計が払った商品代と同じなら申告の単価（名入れなどの追加の代金が入っている）、ちがえば注文の単価
    const useDeclared = mine.every((o) => declared.has(o.key)) && mine.reduce((a, o) => a + count(o) * declared.get(o.key)!, 0) === p.goods;
    const weights = mine.map((o) => count(o) * (useDeclared ? declared.get(o.key)! : o.unitFen));
    const [goodsYen, shipYen] = allocate(conv.yen[n], [Math.max(0, p.goods), Math.max(0, p.ship)]);
    const [lineGoods, lineShip] = [allocate(goodsYen, weights), allocate(shipYen, weights)];
    const lineShipFen = allocate(Math.max(0, p.ship), weights);
    mine.forEach((o, i) => {
      if (count(o) === 0) return;
      const parts = plan.shipments.map((sh) => sh.rows.filter((r) => r.key === o.key).reduce((a, r) => a + r.qty, 0));
      const byPart = [...parts, count(o) - parts.reduce((a, b) => a + b, 0)].map((x) => Math.max(0, x));
      const [g, y, f] = [allocate(lineGoods[i], byPart), allocate(lineShip[i], byPart), allocate(lineShipFen[i], byPart)];
      plan.shipments.forEach((sh, k) => {
        if (byPart[k] === 0) return;
        sh.goods.push({ key: o.key, orderNo: o.orderNo, itemId: o.itemId, qty: byPart[k], yen: g[k] });
        const c = shipCosts.get(sh.shipNo) ?? { kind: "cn_shipping" as const, note: "注文ごとの合計", fen: 0, yen: 0 };
        shipCosts.set(sh.shipNo, { ...c, fen: c.fen + f[k], yen: c.yen + y[k] });
      });
      const rest = byPart[parts.length];
      if (rest > 0) plan.pending.push({ key: o.key, orderNo: o.orderNo, itemId: o.itemId, qty: rest, yen: g[parts.length] + y[parts.length] });
    });
  }
  for (const sh of plan.shipments)
    for (const orderNo of new Set(sh.rows.flatMap((r) => (r.key ? [r.key.split("#")[0]] : []))))
      if (!paid.has(orderNo)) errors.push(`注文 ${orderNo} の支払いが、入出金明細にありません。支払った日を含む期間で出し直してください。`);

  // ---- 国際送料・そのほかの費用を便に結ぶ ----
  for (const [n, s] of spends.entries()) {
    const e = s.expense;
    if (!e) continue;
    const intl = e.reason === "国際送料";
    const named = plan.shipments.find((sh) => e.note.includes(sh.shipNo));
    if (intl && named) named.shippedOn = /(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(e.note)?.slice(1).map((x) => x.padStart(2, "0")).join("-") ?? e.at.slice(0, 10);
    const note = e.note.replace(/^.*?備考:\s*/, "");
    plan.expenses.push({ txnNo: e.txnNo, at: e.at, note: note || e.reason, fen: s.fen, yen: conv.yen[n], shipNo: named?.shipNo ?? null, needsCheck: false });
  }
  for (const x of plan.expenses) {
    const e = ledger.find((l) => l.txnNo === x.txnNo)!;
    const intl = e.reason === "国際送料";
    const chosen = choices.expenses?.[x.txnNo];
    if (chosen !== undefined && (chosen === "" || plan.shipments.some((sh) => sh.shipNo === chosen))) x.shipNo = chosen || null;
    else if (x.shipNo === null && !intl) {
      // 便の番号が書いていない費用：パレットは船便。日付がいちばん近い便とみて、人に確かめてもらう
      const days = (sh: Shipment) => Math.abs(Date.parse(e.at.slice(0, 10)) - Date.parse(sh.shippedOn ?? ""));
      const near = plan.shipments.filter((sh) => sh.shippedOn && (!PALLET.test(e.note) || sh.via === "sea")).sort((a, b) => days(a) - days(b))[0];
      if (near) Object.assign(x, { shipNo: near.shipNo, needsCheck: true });
    }
    const sh = plan.shipments.find((y) => y.shipNo === x.shipNo);
    if (sh) sh.costs.push({ kind: intl || PALLET.test(e.note) ? "intl_shipping" : "other", note: x.note, fen: x.fen, yen: x.yen });
    else warnings.push(`費用「${x.note}」（${cny(x.fen)}）は、この書類のどの便にも入れていません。`);
  }
  for (const sh of plan.shipments) {
    const cn = shipCosts.get(sh.shipNo);
    if (cn && cn.yen > 0) sh.costs.unshift(cn);
    if (sh.shippedOn === null) warnings.push(`便 ${sh.shipNo} の国際送料が、入出金明細にまだありません。請求が来たら、登録した仕入れの画面で足してください。`);
  }
  return plan;
}

/** 登録する形：単価は円未満を切り捨て、切り捨てた分の合計を「その他の諸費用」にして、払った額と1円まで合わせる */
export function purchaseLines(sh: Shipment): { goods: (Good & { unitPrice: number })[]; costs: Cost[]; total: number } {
  const goods = sh.goods.map((g) => ({ ...g, unitPrice: Math.floor(g.yen / g.qty) }));
  const rest = goods.reduce((a, g) => a + g.yen - g.unitPrice * g.qty, 0);
  const costs = sh.costs.filter((c) => c.yen > 0);
  if (rest > 0) costs.push({ kind: "other", note: "単価を円にした端数", fen: 0, yen: rest });
  return { goods, costs, total: goods.reduce((a, g) => a + g.unitPrice * g.qty, 0) + costs.reduce((a, c) => a + c.yen, 0) };
}
