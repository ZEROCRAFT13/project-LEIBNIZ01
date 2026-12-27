"use client";

import Link from "next/link";
import { startTransition, useActionState, useState } from "react";
import { uploadImportAction, type UploadState } from "@/app/imports/upload/actions";
import { Card, Tag } from "@/components/ui";
import { yen } from "@/lib/format";
import { costKindLabel } from "@/lib/import-calc";
import type { Input, ItemChoice, ItemView, ShipmentView, View } from "@/lib/import-docs/register";
import { partCategoryLabel } from "@/lib/labels";

// 輸入の書類をまとめて選ぶ → 読み取った結果と原価の見込みを見る → 直す → 登録。
// 選んだファイルは画面が持っていて、計算し直すときも登録するときも同じものを送る（サーバーには保存しない）。

const field = "h-9 rounded-md border border-stone-400 bg-white px-2 text-sm";
const primary = "h-11 rounded-md bg-blue-800 px-4 font-bold text-white disabled:opacity-60";
const second = "h-11 rounded-md border border-blue-800 px-4 font-bold text-blue-800 disabled:opacity-60";
const cny = (fen: number) => `${(fen / 100).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}元`;
const viaLabel = { sea: "船便", ocs: "OCS" } as const;

export function UploadImport({ today }: { today: string }) {
  const [state, act, pending] = useActionState<UploadState, FormData>(uploadImportAction, null);
  const [files, setFiles] = useState<File[]>([]);
  const [input, setInput] = useState<Input>({});
  // 直したあと、まだ計算し直していない
  const [dirty, setDirty] = useState(false);
  const view = state?.view ?? null;
  const change = (patch: Partial<Input>) => {
    setInput((v) => ({ ...v, ...patch, checked: false }));
    setDirty(true);
  };
  const send = (op: "preview" | "register", list = files, value = input) => {
    const fd = new FormData();
    for (const f of list) fd.append("files", f);
    fd.set("op", op);
    fd.set("input", JSON.stringify({ ...value, seenTotal: view?.total ?? null }));
    setDirty(false);
    startTransition(() => act(fd));
  };
  const fresh = view ? view.shipments.some((s) => s.purchaseId === null) || view.deposits.some((d) => d.use) : false;

  return (
    <>
      <Card title="1. 書類を選ぶ" aside="注文一覧・入出金明細・出荷リスト・インボイス（船便・OCS）をまとめて">
        <div className="flex flex-col gap-3 px-5 py-4">
          <input
            type="file"
            multiple
            accept=".xlsx,.xls"
            aria-label="輸入の書類"
            className="text-sm"
            onChange={(e) => {
              const list = [...(e.currentTarget.files ?? [])];
              setFiles(list);
              setInput({});
              if (list.length > 0) send("preview", list, {});
            }}
          />
          <p className="text-sm text-stone-600">入出金明細は、入金した日と注文を払った日を含む期間で出してください。ファイルは計算にだけ使い、保存しません。</p>
          {pending && <p role="status" className="text-sm text-stone-600">読み取っています…</p>}
          {view && (
            <ul className="flex flex-col gap-1 text-sm">
              {view.files.map((f) => (
                <li key={f.name}>
                  <Tag tone={f.error ? "amber" : "green"}>{f.kind}</Tag> {f.name}
                  {f.error && <span className="text-red-900">　{f.error}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
      {!view && <Result state={state} />}
      {view && <Notes tone="error" title="直すところ" list={view.errors} />}
      {view && <Notes tone="warn" title="知っておくこと" list={view.warnings} />}
      {view && view.shipments.length > 0 && (
        <fieldset disabled={pending} className="contents">
          <Agent view={view} input={input} change={change} />
          {view.shipments.map((s) => (
            <ShipmentCard key={s.shipNo} s={s} view={view} input={input} change={change} />
          ))}
          <Items view={view} input={input} change={change} />
          <Money view={view} input={input} change={change} today={today} />
          <div className="flex flex-col gap-3 rounded-md border border-stone-300 bg-white px-5 py-4">
            <p>
              これから登録する便の合計 <strong className="font-mono text-lg">{yen(view.total)}</strong>
              <span className="text-sm text-stone-600">（商品代＋諸費用。関税・輸入消費税は、請求が来たら仕入れの画面で足します）</span>
            </p>
            {view.needsCheck && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1 h-5 w-5" checked={input.checked ?? false} disabled={dirty} onChange={(e) => setInput((v) => ({ ...v, checked: e.target.checked }))} />
                「要確認」の行を、書類と見比べて確かめた
              </label>
            )}
            <Result state={state} />
            <div className="flex flex-wrap gap-3">
              <button type="button" className={second} disabled={!dirty} onClick={() => send("preview")}>
                計算し直す
              </button>
              <button type="button" className={primary} disabled={dirty || !fresh || view.errors.length > 0 || (view.needsCheck && !input.checked)} onClick={() => send("register")}>
                登録
              </button>
            </div>
          </div>
        </fieldset>
      )}
    </>
  );
}

/** 登録の結果。押したボタンのすぐ上に出す */
function Result({ state }: { state: UploadState }) {
  if (!state?.message) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={`rounded-md px-4 py-3 ${state.ok ? "bg-green-100 text-green-950" : "bg-red-100 text-red-900"}`}>
      {state.message}{" "}
      {state.ok &&
        state.view?.shipments.map((s) =>
          s.purchaseId === null ? null : (
            <Link key={s.shipNo} href={`/purchases/${s.purchaseId}`} className="mr-3 underline">
              {viaLabel[s.via]} {s.shipNo}
            </Link>
          ),
        )}
    </p>
  );
}

type Part = { view: View; input: Input; change: (patch: Partial<Input>) => void };

function Notes({ tone, title, list }: { tone: "error" | "warn"; title: string; list: string[] }) {
  if (list.length === 0) return null;
  return (
    <section role={tone === "error" ? "alert" : undefined} className={`rounded-md px-4 py-3 text-sm ${tone === "error" ? "bg-red-100 text-red-900" : "bg-amber-50 text-stone-800"}`}>
      <h2 className="font-bold">{title}</h2>
      <ul className="list-disc pl-5">
        {list.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </section>
  );
}

function Agent({ view, input, change }: Part) {
  if (view.agents.length === 0) return <p className="text-sm text-stone-600">代行業者がまだないので、「イーウーパスポート」を登録します。</p>;
  if (view.agents.length === 1) return null;
  return (
    <label className="flex items-center gap-2 text-sm font-medium">
      代行業者
      <select className={field} value={input.supplierId ?? view.supplierId ?? ""} onChange={(e) => change({ supplierId: Number(e.target.value) || null })}>
        <option value="">選ぶ</option>
        {view.agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function ShipmentCard({ s, view, input, change }: Part & { s: ShipmentView }) {
  const name = new Map(view.items.map((i) => [i.itemId, i.name]));
  const open = s.rows.some((r) => r.needsCheck || r.key === null || r.how === "choice");
  return (
    <Card title={`${viaLabel[s.via]} ${s.shipNo}`} aside={s.shippedOn ? `発送 ${s.shippedOn}` : "国際送料がまだありません"}>
      <div className="flex flex-col gap-4 overflow-x-auto px-5 py-4 text-sm">
        {s.purchaseId !== null && (
          <p>
            <Tag tone="gray">登録済み</Tag>{" "}
            <Link href={`/purchases/${s.purchaseId}`} className="text-blue-800 underline">
              仕入れの画面へ
            </Link>
          </p>
        )}
        <table className="w-full">
          <thead className="text-left text-stone-600">
            <tr>
              <th className="py-1 font-medium">商品</th>
              <th className="whitespace-nowrap py-1 pl-4 text-right font-medium">数</th>
              <th className="whitespace-nowrap py-1 pl-4 text-right font-medium">商品代</th>
              <th className="whitespace-nowrap py-1 pl-4 text-right font-medium">諸費用</th>
              <th className="whitespace-nowrap py-1 pl-4 text-right font-medium">1個の原価（見込み）</th>
            </tr>
          </thead>
          <tbody>
            {s.goods.map((g, i) => (
              <tr key={i} className="border-t border-stone-100">
                <td className="py-1">{name.get(g.itemId)}</td>
                <td className="whitespace-nowrap py-1 pl-4 text-right font-mono">{g.qty}</td>
                <td className="whitespace-nowrap py-1 pl-4 text-right font-mono">{yen(g.goods)}</td>
                <td className="whitespace-nowrap py-1 pl-4 text-right font-mono">{yen(g.alloc)}</td>
                <td className="whitespace-nowrap py-1 pl-4 text-right font-mono font-bold">{yen(g.unitCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul>
          {s.costs.map((c, i) => (
            <li key={i} className="flex flex-wrap gap-x-3">
              <span>
                {costKindLabel[c.kind]}（{c.note}）
              </span>
              <span className="ml-auto font-mono">
                {c.fen > 0 && `${cny(c.fen)} → `}
                {yen(c.yen)}
              </span>
            </li>
          ))}
          <li className="flex border-t border-stone-200 font-bold">
            合計<span className="ml-auto font-mono">{yen(s.total)}</span>
          </li>
        </ul>
        {!s.byVolume && <p className="text-amber-900">容積が分からない商品があるので、国際送料を重さか数で分けています。下の「部品」で全部の容積を入れると、容積で分けます。</p>}
        <details open={open}>
          <summary className="cursor-pointer text-blue-800">インボイスの行と注文の対応（{s.rows.length}行）</summary>
          <table className="mt-2 w-full">
            <tbody>
              {s.rows.map((r) => (
                <tr key={r.id} className="border-t border-stone-100">
                  <td className="py-1 pr-2">
                    {r.name}　{r.qty}個 × {cny(r.unitFen)}
                  </td>
                  <td className="py-1">
                    <select
                      aria-label={`${r.name} ${r.qty}個の注文`}
                      className={`${field} w-full max-w-lg`}
                      value={input.rows?.[r.id] || r.key || ""}
                      onChange={(e) => change({ rows: { ...input.rows, [r.id]: e.target.value } })}
                    >
                      <option value="">選ぶ</option>
                      {view.lines.map((l) => (
                        <option key={l.key} value={l.key}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-1 pl-2">{(r.needsCheck || r.key === null) && <Tag tone="amber">要確認</Tag>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </Card>
  );
}

function Items({ view, input, change }: Part) {
  const set = (i: ItemView, patch: Partial<ItemChoice>) =>
    change({ items: { ...input.items, [i.itemId]: { partModelId: i.partModelId, name: i.name, category: i.category, volumeL: i.volumeL, ...input.items?.[i.itemId], ...patch } } });
  return (
    <Card title="部品" aside="新しい商品は、部品の型番を自動で作ります。前に登録した商品は、同じ部品に結びます">
      <ul className="flex flex-col divide-y divide-stone-100 px-5 py-2 text-sm">
        {view.items.map((i) => {
          const c = { ...i, ...input.items?.[i.itemId] };
          return (
            <li key={i.itemId} className="flex flex-col gap-1 py-3">
              <span className="text-xs text-stone-600">{i.original}</span>
              {i.known ? (
                <span>
                  {i.name} <Tag tone="green">前と同じ部品</Tag>
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="部品" className={`${field} w-56`} value={c.partModelId ?? ""} onChange={(e) => set(i, { partModelId: Number(e.target.value) || null })}>
                    <option value="">新しい部品を作る</option>
                    {view.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}（{m.modelNo}）
                      </option>
                    ))}
                  </select>
                  {c.partModelId === null && (
                    <>
                      <input aria-label="部品の名前" className={`${field} min-w-64 flex-1`} maxLength={100} value={c.name} onChange={(e) => set(i, { name: e.target.value })} />
                      <select aria-label="部品の種類" className={field} value={c.category} onChange={(e) => set(i, { category: e.target.value })}>
                        {Object.entries(partCategoryLabel).map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  <label className="flex items-center gap-1">
                    1個の容積（L）
                    <input aria-label="1個の容積（L）" inputMode="decimal" className={`${field} w-24 font-mono`} value={c.volumeL} onChange={(e) => set(i, { volumeL: e.target.value })} />
                  </label>
                  {i.boxShared && <span className="text-xs text-stone-600">同じ箱の商品と分けた目安</span>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Money({ view, input, change, today }: Part & { today: string }) {
  return (
    <Card title="お金" aside="入出金明細から">
      <div className="flex flex-col gap-4 px-5 py-4 text-sm">
        {view.deposits.map((d) => {
          const c = { use: d.use, on: d.on, ...input.deposits?.[d.txnNo] };
          const set = (patch: Partial<typeof c>) => change({ deposits: { ...input.deposits, [d.txnNo]: { ...c, ...patch } } });
          return (
            <div key={d.txnNo} className="flex flex-wrap items-center gap-3">
              <span>
                前払い <strong className="font-mono">{yen(d.yen)}</strong>（{cny(d.fen)}、1元＝{d.rate / 10000}円）
              </span>
              {d.recorded ? (
                <Tag tone="gray">登録済み</Tag>
              ) : (
                <>
                  <label className="flex items-center gap-1">
                    <input type="checkbox" className="h-5 w-5" checked={c.use} onChange={(e) => set({ use: e.target.checked })} />
                    記録する
                  </label>
                  <label className="flex items-center gap-1">
                    振り込んだ日
                    <input type="date" max={today} className={field} value={c.on} onChange={(e) => set({ on: e.target.value })} />
                  </label>
                  {d.sameAmount && <span className="text-amber-900">同じ額の前払いがもう記録されています。別の入金のときだけ、チェックを入れてください。</span>}
                </>
              )}
            </div>
          );
        })}
        {view.expenses.map((e) => (
          <div key={e.txnNo} className="flex flex-wrap items-center gap-3">
            <span>
              {e.note}　<span className="font-mono">{cny(e.fen)}</span>
            </span>
            <select aria-label={`${e.note} の便`} className={field} value={input.expenses?.[e.txnNo] ?? e.shipNo ?? ""} onChange={(x) => change({ expenses: { ...input.expenses, [e.txnNo]: x.target.value } })}>
              <option value="">どの便にも入れない</option>
              {view.shipments.map((s) => (
                <option key={s.shipNo} value={s.shipNo}>
                  {viaLabel[s.via]} {s.shipNo}
                </option>
              ))}
            </select>
            {e.needsCheck && <Tag tone="amber">要確認</Tag>}
          </div>
        ))}
        {view.pending.length > 0 && (
          <div>
            <p className="font-medium">払ったが、この書類の便に入っていない商品（今回は登録しません。届く便の書類を入れたときに登録します）</p>
            <ul className="list-disc pl-5">
              {view.pending.map((p) => (
                <li key={p.label}>
                  {p.label}　{p.qty}個　<span className="font-mono">{yen(p.yen)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
