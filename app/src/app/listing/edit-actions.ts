"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import {
  addAxis, addChildren, addPart, addRule, createSeries, deleteAxis, deleteChildren, deleteRule, renameAxis, setChildAdj, setChildPart,
  setChildrenEnabled, setChildSku, setFixed, updatePart, updateSeries, type R,
} from "@/lib/listing/edit";
import type { RuleInput } from "@/lib/listing/edit-calc";

// 出品台帳をアプリで直す（代表・管理者だけ）。どれも最初にログインを確かめる

const id = (v: unknown) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const ids = (v: unknown) => (Array.isArray(v) ? v.map(id).filter((n) => n > 0).slice(0, 2000) : []);
const done = (r: R) => {
  if (r.ok) refresh();
  return r;
};

export async function childrenEnabledAction(seriesId: number, childIds: number[], enabled: boolean): Promise<R> {
  const v = await requireManager("/listing");
  return done(await setChildrenEnabled(v.user.id, id(seriesId), ids(childIds), enabled === true));
}
export async function childSkuAction(childId: number, sku: string): Promise<R> {
  const v = await requireManager("/listing");
  return done(await setChildSku(v.user.id, id(childId), sku));
}
export async function childAdjAction(childId: number, adj: string): Promise<R> {
  const v = await requireManager("/listing");
  return done(await setChildAdj(v.user.id, id(childId), adj));
}
export async function childPartAction(childId: number, axisId: number, partId: number, qty: number): Promise<R> {
  const v = await requireManager("/listing");
  return done(await setChildPart(v.user.id, id(childId), id(axisId), id(partId), Number(qty)));
}
export async function addChildrenAction(seriesId: number, picks: { axisId: number; partIds: number[] }[]): Promise<R> {
  const v = await requireManager("/listing");
  const p = (Array.isArray(picks) ? picks : []).slice(0, 12).map((x) => ({ axisId: id(x?.axisId), partIds: ids(x?.partIds) }));
  return done(await addChildren(v.user.id, id(seriesId), p));
}
export async function deleteChildrenAction(seriesId: number, childIds: number[]): Promise<R> {
  const v = await requireManager("/listing");
  return done(await deleteChildren(v.user.id, id(seriesId), ids(childIds)));
}
export async function updatePartAction(partId: number, f: { name?: string; code?: string; titleText?: string; estCost?: string; active?: boolean }): Promise<R> {
  const v = await requireManager("/listing");
  const o = f ?? {};
  return done(await updatePart(v.user.id, id(partId), { name: o.name, code: o.code, titleText: o.titleText, estCost: o.estCost, active: o.active }));
}
export async function addPartAction(categoryKey: string, name: string, estCost: string): Promise<R> {
  const v = await requireManager("/listing");
  return done(await addPart(v.user.id, categoryKey, name, estCost));
}
export async function createSeriesAction(name: string): Promise<R & { id?: number }> {
  const v = await requireManager("/listing");
  const r = await createSeries(v.user.id, name);
  if (r.ok) refresh();
  return r;
}
export async function updateSeriesAction(seriesId: number, f: Record<string, string>): Promise<R> {
  const v = await requireManager("/listing");
  const allowed = ["name", "code", "parentSku", "productType", "variationTheme", "warranty", "extraCost", "defaultQty", "titleTpl", "parentTitleTpl", "skuTpl"];
  const clean: Record<string, unknown> = {};
  for (const k of allowed) if (f && typeof f[k] === "string") clean[k] = f[k];
  return done(await updateSeries(v.user.id, id(seriesId), clean));
}
export async function addAxisAction(seriesId: number, name: string, categoryKey: string): Promise<R> {
  const v = await requireManager("/listing");
  return done(await addAxis(v.user.id, id(seriesId), name, categoryKey));
}
export async function renameAxisAction(seriesId: number, axisId: number, name: string): Promise<R> {
  const v = await requireManager("/listing");
  return done(await renameAxis(v.user.id, id(seriesId), id(axisId), name));
}
export async function deleteAxisAction(seriesId: number, axisId: number): Promise<R> {
  const v = await requireManager("/listing");
  return done(await deleteAxis(v.user.id, id(seriesId), id(axisId)));
}
export async function setFixedAction(seriesId: number, slotKey: string, partId: number | null, qty: number): Promise<R> {
  const v = await requireManager("/listing");
  return done(await setFixed(v.user.id, id(seriesId), slotKey, partId === null ? null : id(partId), Number(qty)));
}
export async function addRuleAction(seriesId: number, rule: RuleInput): Promise<R> {
  const v = await requireManager("/listing");
  const r = rule ?? ({} as RuleInput);
  const conds = (Array.isArray(r.conds) ? r.conds : []).slice(0, 12).map((c) => ({ axis: c?.axis, parts: Array.isArray(c?.parts) ? c.parts.slice(0, 200) : [] }));
  return done(await addRule(v.user.id, id(seriesId), { type: r.type, conds, slot: r.slot, part: r.part, qty: r.qty, label: r.label, amount: r.amount }));
}
export async function deleteRuleAction(seriesId: number, key: string): Promise<R> {
  const v = await requireManager("/listing");
  return done(await deleteRule(v.user.id, id(seriesId), key));
}
