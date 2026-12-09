"use client";

import { useActionState, useState, type ReactNode } from "react";
import { internalAction, type InternalState } from "@/app/internal/actions";

const input = "h-11 rounded-md border border-stone-400 bg-white px-3";
const primary = "h-11 rounded-md bg-stone-800 px-4 font-bold text-white disabled:opacity-60";
const plain = "h-11 rounded-md border border-stone-400 px-4 text-stone-800 disabled:opacity-60";

type Option = { id: number; name: string };

function Message({ state }: { state: InternalState }) {
  if (!state) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}
    </p>
  );
}

/** 行き先：機器か予備（予備なら置き場所） */
function Destination({ assets, defaultAsset = "" }: { assets: Option[]; defaultAsset?: string }) {
  const [dest, setDest] = useState(defaultAsset);
  return (
    <>
      <label className="flex flex-col gap-1 text-sm font-medium">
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
        <label className="flex flex-col gap-1 text-sm font-medium">
          置き場所
          <input name="location" required maxLength={60} placeholder="例：棚B-3" className={input} />
        </label>
      )}
    </>
  );
}

/** 在庫の部品を自社用に払い出す（読んだら欄を空にして、続けて読めるようにする） */
export function IssueForm({ assets, categories, defaultCategory, today }: { assets: Option[]; categories: Option[]; defaultCategory: number | null; today: string }) {
  const [state, action, pending] = useActionState<InternalState, FormData>(internalAction, null);
  // 送るたびにフォームを作り直す（React が入力欄を空に戻すので、行き先の選択も合わせて戻す）
  return (
    <form key={state?.at ?? 0} action={action} className="flex flex-col gap-3">
      <input type="hidden" name="op" value="issue" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium">
          部品のバーコード（シリアル、シリアルのない部品は JAN）
          <input name="code" required autoComplete="off" className={`${input} font-mono`} />
        </label>
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium">
          用途（何に使うか。あとで分かるように）
          <input name="purpose" required maxLength={200} placeholder="例：ローカルLLM用の推論サーバー" className={input} />
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Destination assets={assets} />
        <label className="flex flex-col gap-1 text-sm font-medium">
          経費の区分
          <select name="categoryId" required defaultValue={defaultCategory ?? ""} className={input}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          日付
          <input type="date" name="issuedOn" required max={today} defaultValue={today} className={input} />
        </label>
        <button type="submit" disabled={pending} className={primary}>
          払い出す
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function AssetForm() {
  const [state, action, pending] = useActionState<InternalState, FormData>(internalAction, null);
  return (
    <form key={state?.ok ? state.at : 0} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value="asset" />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          機器の名前
          <input name="name" required maxLength={60} placeholder="例：GPUサーバー1号機" className={input} />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium">
          用途
          <input name="purpose" required maxLength={200} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          置き場所
          <input name="location" required maxLength={60} className={input} />
        </label>
        <button type="submit" disabled={pending} className={plain}>
          機器を足す
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

/** 1つのボタンの操作 */
export function InternalButton({ id, op, tone = "plain", children }: { id: number; op: string; tone?: "plain" | "primary" | "link"; children: ReactNode }) {
  const [state, action, pending] = useActionState<InternalState, FormData>(internalAction, null);
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={pending} className={tone === "link" ? "text-sm text-blue-800 underline" : tone === "primary" ? primary : plain}>
        {children}
      </button>
      {state && !state.ok && <p className="text-sm text-red-900">{state.message}</p>}
    </form>
  );
}

export function MoveForm({ id, assets, current }: { id: number; assets: Option[]; current: string }) {
  const [state, action, pending] = useActionState<InternalState, FormData>(internalAction, null);
  return (
    <form key={state?.at ?? 0} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value="move" />
      <input type="hidden" name="id" value={id} />
      <div className="flex flex-wrap items-end gap-2">
        <Destination assets={assets} defaultAsset={current} />
        <button type="submit" disabled={pending} className={plain}>
          付け替える
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}

export function DisposeForm({ id, today }: { id: number; today: string }) {
  const [state, action, pending] = useActionState<InternalState, FormData>(internalAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="op" value="dispose" />
      <input type="hidden" name="id" value={id} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          どうしたか
          <select name="kind" required defaultValue="" className={input}>
            <option value="" disabled>
              選ぶ
            </option>
            <option value="scrapped">廃棄した</option>
            <option value="sold">売った・譲った</option>
          </select>
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium">
          理由
          <input name="reason" required maxLength={200} placeholder="例：ファンが回らない" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          日付
          <input type="date" name="disposedOn" required max={today} defaultValue={today} className={input} />
        </label>
        <button type="submit" disabled={pending} className={plain}>
          記録する
        </button>
      </div>
      <Message state={state} />
    </form>
  );
}
