import Link from "next/link";
import { orderHref } from "@/lib/task-calc";
import { Suspense, type ReactNode } from "react";
import { AmazonSyncAlert } from "@/components/amazon-sync-status";
import { BackupAlert } from "@/components/backup-alert";
import { LocalLlmAlert } from "@/components/local-llm-alert";
import { Loading, Tag } from "@/components/ui";
import { AD_PRODUCT_LABEL, adRatios, breakevenAcosPct, campaignStateLabel } from "@/lib/amazon-ads/calc";
import { adCampaignsForMonth, adLatestDate, adMonths } from "@/lib/amazon-ads/summary";
import { canFinance, canInbox, canManage, requireUser } from "@/lib/auth/session";
import { getRestockRows } from "@/lib/fba-restock";
import { ymd } from "@/lib/format";
import { money, nowLabel, restockMeter, taskHref } from "@/lib/home-calc";
import { inboxCounts } from "@/lib/pii/inbox";
import { getSalesSummary, summaryMonths } from "@/lib/sales-summary";
import { listOpenTasks, type TaskRow } from "@/lib/tasks";

// ホーム（デザイン「今日やること」）：やることの数、売上と広告、FBA の組立を始める期限、ToDo を1画面で見る。
// 見せるものは役割で変える（売上と広告は代表・管理、FBA は管理する人）。返信待ち（受信箱）は代表・サポート担当に、件数だけ出す。
export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <main className="flex w-full flex-1 flex-col gap-6 px-4 py-7 sm:px-8 sm:pb-12">
      <Suspense fallback={<Loading />}>
        <Dashboard searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

const card = "rounded-lg border border-stone-300 bg-white";
const head = "flex flex-wrap items-center justify-between gap-2 border-b border-stone-300 px-5 py-4";

async function Dashboard({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const [viewer, { denied }] = await Promise.all([requireUser("/"), searchParams]);
  const tasks = await listOpenTasks(viewer.roles);
  const overdue = tasks.filter((t) => t.overdue).length;
  const today = tasks.filter((t) => !t.overdue && t.dueToday).length;
  const byRole = Object.entries(
    tasks.reduce<Record<string, number>>((acc, t) => ({ ...acc, [t.roleName]: (acc[t.roleName] ?? 0) + 1 }), {}),
  );

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="text-sm text-stone-600">{nowLabel()}</div>
          <h1 className="text-2xl font-bold sm:text-[26px]">今日やること {tasks.length}件</h1>
          <div className="text-sm text-stone-700">
            {tasks.length === 0
              ? "終わっていない ToDo はありません"
              : [overdue > 0 ? `期限切れ ${overdue}` : null, today > 0 ? `今日まで ${today}` : null, ...byRole.map(([r, n]) => `${r} ${n}`)]
                  .filter(Boolean)
                  .join(" · ")}
          </div>
        </div>
        <form role="search" action="/trace" className="flex flex-wrap items-center gap-2">
          <label htmlFor="q" className="text-sm text-stone-600">
            管理番号・注文番号・シリアル
          </label>
          <input
            id="q"
            name="q"
            type="search"
            placeholder="ZB-2612-0001"
            className="h-9 w-56 rounded-md border border-stone-400 bg-white px-3 font-mono text-sm"
          />
          <button type="submit" className="h-9 rounded-md border border-stone-400 bg-white px-3.5 text-sm font-medium">
            検索
          </button>
        </form>
      </header>

      {denied === "1" && (
        <p role="alert" className="rounded-md bg-[#fdebd9] px-4 py-3 text-[#7a2e05]">
          その画面を使う役割がありません。必要なら代表に役割を付けてもらってください。
        </p>
      )}
      <AmazonSyncAlert />
      {canManage(viewer) && <BackupAlert />}
      {canManage(viewer) && <LocalLlmAlert />}

      {canInbox(viewer) && (
        <Suspense fallback={null}>
          <InboxWaiting />
        </Suspense>
      )}

      {canFinance(viewer) && (
        <Suspense fallback={<Loading />}>
          <SalesAndAds />
        </Suspense>
      )}

      <div className="flex flex-wrap items-start gap-6">
        <TaskList tasks={tasks} />
        {canManage(viewer) && (
          <Suspense fallback={<Loading />}>
            <FbaDeadlines />
          </Suspense>
        )}
      </div>
    </>
  );
}

/** 返信待ち（受信箱）。件数だけで、件名・相手は出さない */
async function InboxWaiting() {
  const c = await inboxCounts();
  const total = Object.values(c.needsReply).reduce((a, b) => a + b, 0);
  const parts = [
    c.needsReply.amazon > 0 ? `Amazon ${c.needsReply.amazon}` : null,
    c.needsReply.gmail > 0 ? `Gmail ${c.needsReply.gmail}` : null,
    c.needsReply.page > 0 ? `製品ページ ${c.needsReply.page}` : null,
    c.needsReply.line > 0 ? `LINE ${c.needsReply.line}` : null,
  ].filter(Boolean);
  return (
    <section className={`${card} flex flex-wrap items-center justify-between gap-3 px-5 py-4`} aria-labelledby="inbox-h">
      <div className="flex flex-col gap-1">
        <h2 id="inbox-h" className="text-base font-bold">
          返信待ち {total}件
        </h2>
        <div className="text-sm text-stone-700">
          {total === 0 ? "返信を待っている問い合わせはありません" : parts.join(" · ")}
          {c.overdue > 0 && <span className="ml-2 font-bold text-[#8a1c12]">期限切れ {c.overdue}件</span>}
        </div>
      </div>
      <Link href={`/inbox?ch=${(["amazon", "gmail", "page"] as const).find((x) => c.needsReply[x] > 0) ?? "amazon"}`} className="text-sm">
        受信箱を開く
      </Link>
    </section>
  );
}

function Stat({ label, value, sub, tone = "white" }: { label: string; value: string; sub?: ReactNode; tone?: "white" | "plain" }) {
  return (
    <div className={`flex flex-col gap-1.5 rounded-md border border-stone-200 px-4 py-3.5 ${tone === "white" ? "bg-white" : ""}`}>
      <span className="text-xs text-stone-600">{label}</span>
      <span className="font-mono text-xl font-medium sm:text-[22px]">{value}</span>
      {sub && <span className="text-xs text-stone-600">{sub}</span>}
    </div>
  );
}

/** 売上と広告（今月。Amazon）。数字は売上サマリーと同じもの */
async function SalesAndAds() {
  const month = summaryMonths()[0];
  const [[s], [ad], campaigns, adLatest] = await Promise.all([getSalesSummary([month]), adMonths([month]), adCampaignsForMonth(month), adLatestDate()]);
  const r = adRatios(ad);
  const breakeven = breakevenAcosPct(s.gross, s.revenue - s.missingRevenue);
  const pct = (v: number | null) => (v === null ? "—" : `${v}%`);
  const [, mo] = month.split("-");
  return (
    <section className={card} aria-labelledby="sum-h">
      <div className={head}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="sum-h" className="text-base font-bold">
            売上と広告
          </h2>
          <span className="inline-flex overflow-hidden rounded-md border border-stone-400 text-sm">
            <span className="bg-stone-900 px-4 py-1.5 font-medium text-white">Amazon</span>
            <span className="px-4 py-1.5 text-stone-500" title="直販はあとで足します">
              直販
            </span>
          </span>
        </div>
        <span className="text-xs text-stone-600">
          {Number(mo)}月 · SP-API・広告 API{adLatest ? ` · 広告は ${ymd(adLatest)} まで` : ""}
        </span>
      </div>
      <div className="flex flex-wrap">
        <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-3.5 p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-bold">売上サマリー</h3>
            <Link href="/sales" className="text-xs text-blue-800 hover:text-blue-900">
              売上・広告を見る
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <Stat label="売上" value={money(s.revenue)} sub="税抜・割引と返金を引いた額" />
            <Stat label="粗利" value={money(s.gross)} sub={`粗利率 ${pct(s.marginPct)}`} />
            <Stat label="貢献利益" value={money(s.contribution)} sub="手数料・広告を引いた額" />
            <Stat
              label="PC の出荷"
              value={`${s.byKind.pc.units}台`}
              sub={`平均 ${s.byKind.pc.avgPrice === null ? "—" : money(s.byKind.pc.avgPrice)}${s.byKind.parts.units > 0 ? ` · 部品 ${s.byKind.parts.units}個` : ""}`}
            />
          </div>
        </div>
        <div className="flex min-w-0 flex-[1.5_1_520px] flex-col gap-3.5 border-t border-stone-200 bg-stone-50 p-5 lg:border-t-0 lg:border-l">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-bold">広告サマリー</h3>
            <span className="text-xs text-stone-600">SP・SB・SD{breakeven !== null ? ` · 損益分岐 ACOS ${breakeven}%` : ""}</span>
          </div>
          {!adLatest ? (
            <p className="text-sm text-stone-600">
              広告 API の実績がまだありません（
              <Link href="/settings/amazon-ads" className="text-blue-800 underline">
                設定 → Amazon 広告
              </Link>
              ）。
            </p>
          ) : (
            <>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-2.5">
                <Stat label="広告費" value={money(ad.cost)} sub={`売上比（TACoS）${pct(s.tacosPct)}`} />
                <Stat label="広告経由の売上" value={money(ad.sales)} sub={`${ad.orders}件`} />
                <Stat
                  label="ACOS"
                  value={pct(r.acosPct)}
                  sub={breakeven === null || r.acosPct === null ? "—" : r.acosPct > breakeven ? "損益分岐を超過" : "損益分岐の内側"}
                />
                <Stat label="ROAS" value={r.roas === null ? "—" : String(r.roas)} sub={breakeven ? `損益分岐 ${Math.round(10000 / breakeven) / 100}` : undefined} />
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-stone-700">
                <span>
                  表示回数 <span className="font-mono font-medium text-stone-900">{ad.impressions.toLocaleString("ja-JP")}</span>
                </span>
                <span>
                  CTR <span className="font-mono font-medium text-stone-900">{pct(r.ctrPct)}</span>
                </span>
                <span>
                  CPC <span className="font-mono font-medium text-stone-900">{r.cpc === null ? "—" : money(r.cpc)}</span>
                </span>
                <span>
                  広告 CVR{" "}
                  <span className="font-mono font-medium text-stone-900">{ad.clicks > 0 ? `${Math.round((ad.orders * 10000) / ad.clicks) / 100}%` : "—"}</span>
                </span>
              </div>
              {campaigns.length > 0 && (
                <div className="overflow-x-auto rounded-md border border-stone-200 bg-white">
                  <table className="w-full min-w-[440px] border-collapse text-sm">
                    <thead>
                      <tr className="text-xs text-stone-600">
                        <th className="border-b border-stone-300 px-3 py-2 text-left font-medium">キャンペーン</th>
                        <th className="border-b border-stone-300 px-3 py-2 text-right font-medium">広告費</th>
                        <th className="border-b border-stone-300 px-3 py-2 text-right font-medium">ACOS</th>
                        <th className="border-b border-stone-300 px-3 py-2 text-left font-medium">状態</th>
                      </tr>
                    </thead>
                    <tbody>
                      {campaigns.slice(0, 4).map((c) => (
                        <tr key={c.campaignId}>
                          <td className="border-b border-stone-200 px-3 py-2">{c.name}</td>
                          <td className="whitespace-nowrap border-b border-stone-200 px-3 py-2 text-right font-mono">{money(c.cost)}</td>
                          <td className="border-b border-stone-200 px-3 py-2 text-right">
                            <Tag tone={breakeven !== null && c.acosPct !== null && c.acosPct > breakeven ? "amber" : "gray"}>{pct(c.acosPct)}</Tag>
                          </td>
                          <td className="border-b border-stone-200 px-3 py-2">
                            <Tag tone={c.state?.toUpperCase() === "ENABLED" ? "blue" : "gray"}>
                              {AD_PRODUCT_LABEL[c.adProduct]} · {campaignStateLabel(c.state)}
                            </Tag>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** やること（ToDo）。期限切れ → 期限の近い順。開くと、もとの画面へ */
function TaskList({ tasks }: { tasks: TaskRow[] }) {
  const shown = tasks.slice(0, 10);
  return (
    <section className={`${card} min-w-0 flex-[3_1_520px]`} aria-labelledby="tasks-h">
      <div className={head}>
        <h2 id="tasks-h" className="text-base font-bold">
          やること {tasks.length}件
        </h2>
        <Link href="/todo" className="text-xs text-blue-800 hover:text-blue-900">
          ToDo をすべて見る
        </Link>
      </div>
      {shown.length === 0 ? (
        <p className="px-5 py-6 text-sm text-stone-600">終わっていない ToDo はありません。</p>
      ) : (
        <ul>
          {shown.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-3.5 border-b border-stone-200 px-5 py-3 last:border-0">
              <span className="w-20 text-center">
                <Tag tone={t.overdue ? "red" : t.dueToday ? "amber" : "gray"}>{t.roleName}</Tag>
              </span>
              <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-0.5">
                <span className="text-sm font-medium">{t.title}</span>
                <span className="text-xs text-stone-600">
                  {t.overdue ? "期限切れ · " : t.dueToday ? "今日まで · " : ""}
                  {t.dueAt ? `期限 ${ymd(t.dueAt)}` : "期限なし"}
                  {t.assignee ? ` · ${t.assignee}` : ""}
                </span>
              </div>
              <Link
                href={t.order ? orderHref(t.order) : taskHref(t.description)}
                className="flex h-9 items-center rounded-md border border-stone-400 bg-white px-3.5 text-sm font-medium"
              >
                開く
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** FBA 在庫：組立を始める期限（売れている機種だけ。期限の近い順） */
async function FbaDeadlines() {
  const { settings, rows } = await getRestockRows();
  const selling = rows.filter((r) => r.level !== "no_sales").sort((a, b) => (a.startBy ?? "9999").localeCompare(b.startBy ?? "9999"));
  if (selling.length === 0) return null;
  return (
    <section className={`${card} min-w-0 flex-[2_1_380px]`} aria-labelledby="fba-h">
      <div className="flex flex-col gap-1 border-b border-stone-300 px-5 py-4">
        <h2 id="fba-h" className="text-base font-bold">
          FBA 在庫：組立を始める期限
        </h2>
        <span className="text-xs text-stone-600">
          組立〜FBA 受領まで {settings.leadDays}日で計算 · 過去{settings.windowDays}日の販売ペース
        </span>
      </div>
      {selling.slice(0, 5).map((r) => {
        const fba = r.fulfillable ?? 0;
        const coming = (r.inbound ?? 0) + r.pipeline;
        const m = restockMeter(fba, coming, r.perDay, settings.leadDays + settings.coverDays);
        const unit = r.kind === "parts" ? "個" : "台";
        return (
          <div key={r.skuId} className={`flex flex-col gap-2.5 border-b border-stone-200 px-5 py-3.5 last:border-0 ${r.level === "late" ? "bg-[#fff4f2]" : ""}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-sm font-medium">{r.skuCode}</span>
              <Tag tone={r.level === "late" ? "red" : r.level === "soon" ? "amber" : "gray"}>
                {r.level === "late" ? `欠品見込み ${r.stockoutDate ? ymd(r.stockoutDate) : ""}` : `${r.startBy ? ymd(r.startBy) : "—"} までに開始`}
              </Tag>
            </div>
            <div className="flex h-2 overflow-hidden rounded bg-stone-200" aria-hidden="true">
              <div className="bg-blue-800" style={{ width: `${m.fbaPct}%` }} />
              <div className="bg-blue-300" style={{ width: `${m.comingPct}%` }} />
            </div>
            <div className="flex flex-wrap justify-between gap-2 text-xs text-stone-700">
              <span>
                FBA <span className="font-mono font-medium text-stone-900">{fba}{unit}</span> · 輸送中・組立中{" "}
                <span className="font-mono font-medium text-stone-900">{coming}{unit}</span> · 1日 <span className="font-mono">{r.perDay}{unit}</span>
              </span>
              <span>
                残り約 <span className="font-mono font-medium text-stone-900">{r.daysLeft ?? "—"}日</span>
              </span>
            </div>
            {r.level !== "ok" && r.suggestQty > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-stone-700">補充の目安 {r.suggestQty}{unit}</span>
                <Link href="/assembly" className="flex h-9 items-center rounded-md bg-blue-800 px-3.5 text-sm font-medium text-white hover:bg-blue-900">
                  {r.suggestQty}{unit}の{r.kind === "parts" ? "梱包" : "組立"}へ
                </Link>
              </div>
            )}
          </div>
        );
      })}
      <div className="px-5 py-3 text-right">
        <Link href="/fba" className="text-xs text-blue-800 hover:text-blue-900">
          FBA の画面へ
        </Link>
      </div>
    </section>
  );
}
