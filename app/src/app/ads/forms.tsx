"use client";

import { useActionState } from "react";
import { approveAction, capAction, createDraftAction, discardDraftAction, ratioAction, regenerateAction, rejectAction, type AdsActionState } from "./actions";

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
