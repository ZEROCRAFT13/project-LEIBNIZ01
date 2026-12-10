"use client";

import { useActionState, useState } from "react";
import { lineInternalAction, type ReceiveState } from "@/app/purchases/actions";
import type { LineInternalMark } from "@/lib/internal-parts";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";
type Option = { id: number; name: string };

function Message({ state }: { state: ReceiveState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

// 仕入れの明細の「自社用」の印。付けておくと、入荷した部品をそのまま払い出す（自社の機器に付けるか、予備にする）
export function LineInternal({
  purchaseId,
  lineId,
  mark,
  canChange,
  assets,
  categories,
  defaultCategory,
}: {
  purchaseId: number;
  lineId: number;
  mark: LineInternalMark | null;
  /** まだ入荷を待っている分があるときだけ変えられる */
  canChange: boolean;
  assets: Option[];
  categories: Option[];
  defaultCategory: number | null;
}) {
  const [state, action, pending] = useActionState<ReceiveState, FormData>(lineInternalAction, null);
  // 開いた時刻より後に保存できたら、フォームを閉じる
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const editing = openedAt !== null && !(state?.ok && state.at > openedAt);
  const setEditing = (on: boolean) => setOpenedAt(on ? Date.now() : null);
  const [dest, setDest] = useState("");

  if (mark && !editing) {
    return (
      <div className="flex flex-col gap-2 rounded-md bg-violet-50 px-3 py-2 text-sm text-violet-950">
        <p>
          <span className="font-bold">自社用</span>：{mark.purpose} → {mark.asset ? `${mark.asset}に付ける` : `予備（${mark.location}）`}（{mark.category}）。入荷するとそのまま払い出します。
        </p>
        {canChange && (
          <form action={action} className="flex flex-wrap gap-2">
            <input type="hidden" name="purchaseId" value={purchaseId} />
            <input type="hidden" name="lineId" value={lineId} />
            <button type="button" onClick={() => setEditing(true)} className="h-9 rounded-md border border-violet-400 px-3">
              変える
            </button>
            <button type="submit" name="op" value="unmark" disabled={pending} className="h-9 rounded-md border border-violet-400 px-3 disabled:opacity-60">
              印を外す
            </button>
          </form>
        )}
        <Message state={state} />
      </div>
    );
  }
  if (!canChange) return null;
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} className="self-start text-sm text-blue-800 underline">
        自社で使う部品にする（入荷と同時に払い出す）
      </button>
    );
  }
  return (
    <form
      action={action}
      className="flex flex-col gap-2 rounded-md border border-violet-300 p-3 text-sm"
    >
      <input type="hidden" name="purchaseId" value={purchaseId} />
      <input type="hidden" name="lineId" value={lineId} />
      <input type="hidden" name="op" value="mark" />
      <label className="flex flex-col gap-1 font-medium">
        用途（何に使うか）
        <input name="purpose" required maxLength={200} defaultValue={mark?.purpose ?? ""} placeholder="例：ローカルLLM用の推論サーバー" className={input} />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 font-medium">
          行き先
          <select name="assetId" required value={dest} onChange={(e) => setDest(e.target.value)} className={input}>
            <option value="" disabled>
              選ぶ
            </option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}に付ける
              </option>
            ))}
            <option value="spare">予備にする</option>
          </select>
        </label>
        {dest === "spare" && (
          <label className="flex flex-col gap-1 font-medium">
            置き場所
            <input name="location" required maxLength={60} placeholder="例：棚B-3" className={input} />
          </label>
        )}
        <label className="flex flex-col gap-1 font-medium">
          経費の区分
          <select name="categoryId" required defaultValue={defaultCategory ?? ""} className={input}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={pending} className="h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60">
          印を付ける
        </button>
        <button type="button" onClick={() => setEditing(false)} className="h-11 rounded-md border border-stone-400 px-4">
          やめる
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}
