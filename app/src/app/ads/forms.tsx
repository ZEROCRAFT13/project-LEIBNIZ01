"use client";

import { useActionState } from "react";
import { campaignMainAction, approveAction, capAction, createDraftAction, discardDraftAction, ratioAction, regenerateAction, rejectAction, seriesPolicyAction, skuRoleAction, registerSaleAction, saleDecisionAction, subcapAction, type AdsActionState } from "./actions";

function Message({ state }: { state: AdsActionState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`text-sm ${state.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {state.message}
    </p>
  );
}

/** 承認して反映・見送り。承認は確かめてから（広告 API で本当に変わる） */
export function DecideButtons({ id, label }: { id: number; label: string }) {
  const [a, approve, approving] = useActionState(approveAction, null);
  const [r, reject, rejecting] = useActionState(rejectAction, null);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <form
          action={approve}
          onSubmit={(e) => {
            if (!window.confirm(`「${label}」を広告に反映します。よろしいですか？`)) e.preventDefault();
          }}
        >
          <input type="hidden" name="id" value={id} />
          <button type="submit" disabled={approving || rejecting} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-60">
            {approving ? "反映しています…" : "承認して反映"}
          </button>
        </form>
        <form action={reject}>
          <input type="hidden" name="id" value={id} />
          <button type="submit" disabled={approving || rejecting} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 disabled:opacity-60">
            見送る
          </button>
        </form>
      </div>
      <Message state={a ?? r} />
    </div>
  );
}

export function RegenerateButton() {
  const [s, act, pending] = useActionState(regenerateAction, null);
  return (
    <form action={act} className="flex flex-col gap-1.5">
      <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center self-start rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 disabled:opacity-60">
        {pending ? "作っています…" : "案を作り直す"}
      </button>
      <Message state={s} />
    </form>
  );
}

export function RatioForm({ pct }: { pct: number }) {
  const [s, act, pending] = useActionState(ratioAction, null);
  return (
    <form action={act} className="flex flex-col gap-1.5">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        目標の ACOS ＝ 損益分岐の
        <input name="pct" type="number" min={10} max={150} step={1} defaultValue={pct} className="w-20 rounded-md border border-[#cfcfc8] px-2 py-1.5 text-right font-mono" />
        %
        <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3 text-sm font-medium disabled:opacity-60">
          変える
        </button>
      </label>
      <Message state={s} />
    </form>
  );
}

/** 広告の1日の上限（代表が決める。消せない） */
export function CapForm({ cap }: { cap: number | null }) {
  const [s, act, pending] = useActionState(capAction, null);
  return (
    <form action={act} className="flex flex-col gap-1.5">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        1日の上限
        <input name="cap" type="number" min={100} step={100} defaultValue={cap ?? 3000} className="w-32 rounded-md border border-[#cfcfc8] px-2 py-1.5 text-right font-mono" />
        円
        <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3 text-sm font-medium disabled:opacity-60">
          {cap === null ? "決める" : "変える"}
        </button>
      </label>
      <Message state={s} />
    </form>
  );
}

/** 下書き：承認して作成・破棄 */
export function DraftButtons({ id, label, retry, canDiscard }: { id: number; label: string; retry: boolean; canDiscard: boolean }) {
  const [a, create, creating] = useActionState(createDraftAction, null);
  const [d, discard, discarding] = useActionState(discardDraftAction, null);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <form
          action={create}
          onSubmit={(e) => {
            if (!window.confirm(`「${label}」を Amazon に作ります。作るとすぐ配信が始まります。よろしいですか？`)) e.preventDefault();
          }}
        >
          <input type="hidden" name="id" value={id} />
          <button type="submit" disabled={creating || discarding} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-3.5 text-sm font-medium text-white disabled:opacity-60">
            {creating ? "作っています…" : retry ? "続きから作り直す" : "承認して作成"}
          </button>
        </form>
        {canDiscard && (
          <form action={discard}>
            <input type="hidden" name="id" value={id} />
            <button type="submit" disabled={creating || discarding} className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 disabled:opacity-60">
              破棄
            </button>
          </form>
        )}
      </div>
      <Message state={a ?? d} />
    </div>
  );
}

const inputCls = "rounded-md border border-[#cfcfc8] px-2 py-1 text-right font-mono";
const btnCls = "inline-flex min-h-8 items-center rounded-md border border-[#cfcfc8] bg-white px-2.5 text-xs font-medium disabled:opacity-60";

/** 方針表：シリーズの TACoS の目標・決めた割合・オートの予算の割合。案があれば「案の割合にする」 */
export function SeriesPolicyForm({ seriesKey, tacos, ratio, auto, suggested }: { seriesKey: string; tacos: number | null; ratio: number | null; auto: number | null; suggested: number | null }) {
  const [s, act, pending] = useActionState(seriesPolicyAction, null);
  return (
    <form action={act} className="flex flex-col gap-1">
      <input type="hidden" name="key" value={seriesKey} />
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <label className="flex items-center gap-1">
          TACoS 目標
          <input name="tacos" type="number" min={0.1} max={100} step={0.1} defaultValue={tacos ?? ""} className={`${inputCls} w-16`} />%
        </label>
        <label className="flex items-center gap-1">
          割合
          <input key={`r${ratio ?? ""}`} name="ratio" type="number" min={50} max={100} step={1} defaultValue={ratio ?? ""} placeholder="全体" className={`${inputCls} w-16`} />%
        </label>
        <label className="flex items-center gap-1">
          オート
          <input name="auto" type="number" min={0} max={100} step={1} defaultValue={auto ?? ""} className={`${inputCls} w-14`} />%
        </label>
        <button type="submit" disabled={pending} className={btnCls}>
          保存
        </button>
      </div>
      {suggested !== null && (
        <button
          type="submit"
          disabled={pending}
          className={`${btnCls} self-start border-blue-800 text-[#1a44b8]`}
          onClick={(e) => {
            const f = e.currentTarget.form;
            const r = f?.elements.namedItem("ratio");
            if (r instanceof HTMLInputElement) r.value = String(suggested);
          }}
        >
          案の割合（{suggested}%）にする
        </button>
      )}
      <Message state={s} />
    </form>
  );
}

const ROLE_OPTIONS = [
  ["main", "主力"],
  ["normal", "ふつう"],
  ["spec_only", "スペック指名だけ"],
  ["none", "広告しない"],
] as const;

/** 機種の役割 */
export function SkuRoleForm({ skuId, role, note }: { skuId: number; role: string; note: string }) {
  const [s, act, pending] = useActionState(skuRoleAction, null);
  return (
    <form action={act} className="flex flex-wrap items-center gap-1.5 text-xs">
      <input type="hidden" name="skuId" value={skuId} />
      <select name="role" defaultValue={role} aria-label="役割" className="rounded-md border border-[#cfcfc8] bg-white px-2 py-1">
        {ROLE_OPTIONS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <input name="note" defaultValue={note} maxLength={200} placeholder="メモ" aria-label="メモ" className="w-40 rounded-md border border-[#cfcfc8] px-2 py-1" />
      <button type="submit" disabled={pending} className={btnCls}>
        保存
      </button>
      <Message state={s} />
    </form>
  );
}

/** 名前に「主力」が入ったキャンペーンの機種を、まとめて「主力」にする */
export function CampaignMainForm({ campaignId, name, count }: { campaignId: string; name: string; count: number }) {
  const [s, act, pending] = useActionState(campaignMainAction, null);
  return (
    <form action={act} className="flex flex-wrap items-center gap-2 text-sm">
      <input type="hidden" name="campaignId" value={campaignId} />
      <span>
        「{name}」で広告している「ふつう」の機種：{count}件
      </span>
      <button type="submit" disabled={pending} className={btnCls}>
        まとめて「主力」にする
      </button>
      <Message state={s} />
    </form>
  );
}

/** セールを登録する（承認は別に押す） */
export function SaleForm({ campaigns }: { campaigns: { id: string; name: string }[] }) {
  const [s, act, pending] = useActionState(registerSaleAction, null);
  return (
    <form action={act} className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1">名前<input name="name" required maxLength={100} className="w-48 rounded-md border border-[#cfcfc8] px-2 py-1" /></label>
        <label className="flex items-center gap-1">開始<input name="starts" type="datetime-local" required className="rounded-md border border-[#cfcfc8] px-2 py-1" /></label>
        <label className="flex items-center gap-1">終了<input name="ends" type="datetime-local" required className="rounded-md border border-[#cfcfc8] px-2 py-1" /></label>
        <label className="flex items-center gap-1">入札の倍率<input name="bidPct" type="number" min={100} max={200} step={5} defaultValue={130} className={`${inputCls} w-20`} />%</label>
        <label className="flex items-center gap-1">1日の予算の上乗せ（1本あたり）<input name="budgetAdd" type="number" min={0} step={100} defaultValue={0} className={`${inputCls} w-24`} />円</label>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1">
        <legend className="text-xs text-stone-600">対象のキャンペーン（SP。時間帯の自動運用に入っているものに倍率が掛かります）</legend>
        {campaigns.map((c) => (
          <label key={c.id} className="flex items-center gap-1 text-xs">
            <input type="checkbox" name="campaignId" value={c.id} />
            {c.name}
          </label>
        ))}
      </fieldset>
      <button type="submit" disabled={pending} className={`${btnCls} self-start`}>登録する</button>
      <Message state={s} />
    </form>
  );
}

export function SaleButtons({ id, canApprove, canCancel }: { id: number; canApprove: boolean; canCancel: boolean }) {
  const [s, act, pending] = useActionState(saleDecisionAction, null);
  return (
    <form action={act} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="id" value={id} />
      {canApprove && <button type="submit" name="do" value="approve" disabled={pending} className={`${btnCls} border-blue-800 text-[#1a44b8]`}>承認する</button>}
      {canCancel && <button type="submit" name="do" value="cancel" disabled={pending} className={btnCls}>取り消す</button>}
      <Message state={s} />
    </form>
  );
}

/** 内訳：PC・小物それぞれの1日の上限 */
export function SubcapForm({ grp, label, cap, used }: { grp: "pc" | "parts"; label: string; cap: number | null; used: number }) {
  const [s, act, pending] = useActionState(subcapAction, null);
  return (
    <form action={act} className="flex flex-col gap-1">
      <input type="hidden" name="grp" value={grp} />
      <label className="flex flex-wrap items-center gap-2 text-sm">
        {label}
        <input name="cap" type="number" min={100} step={100} defaultValue={cap ?? ""} placeholder="決めていない" className={`${inputCls} w-28`} />
        円（配信中 {used.toLocaleString("ja-JP")}円）
        <button type="submit" disabled={pending} className={btnCls}>決める</button>
      </label>
      <Message state={s} />
    </form>
  );
}
