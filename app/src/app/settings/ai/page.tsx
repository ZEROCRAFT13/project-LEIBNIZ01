import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AiButton, IssueWorkerForm } from "@/components/ai/ai-settings";
import { Card, Loading, Tag } from "@/components/ui";
import { GPU_SHARE_OK, modelMatches } from "@/lib/ai/gateway-calc";
import { getLocalModel, listRecentJobs, listWorkers, localHealth } from "@/lib/ai/gateway";
import { requireManager } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { brandName } from "@/lib/brand";

const FIELD_LABEL: Record<string, string> = { kind: "種類", issued_on: "日付", counterparty: "取引先", amount: "金額", invoice_reg_no: "登録番号" };

/** 書類の読み取りの結果：入れた項目だけ（値は書類の画面で見る） */
function filledLabel(result: Record<string, unknown>): string {
  const filled = Array.isArray(result.filled) ? (result.filled as unknown[]).map((f) => FIELD_LABEL[String(f)] ?? String(f)) : [];
  if (filled.length > 0) return `${filled.join("・")}を入れた`;
  return typeof result.note === "string" ? result.note : "入れる項目なし";
}

/** 読めなかったメールの読み取りの結果：何のメールだったか・下書きを作ったか（商品名・金額は下書きで見る） */
function orderMailLabel(result: Record<string, unknown>): string {
  if (result.note) return String(result.note);
  if (result.mailType === "shipping" || result.mailType === "delivered") {
    const what = result.mailType === "shipping" ? "発送" : "配達済み";
    return Number(result.events) > 0 ? `${what}の知らせ ${String(result.events)}件を入れた` : `${what}のメールだったが、番号が見つからない（手で登録）`;
  }
  if (result.mailType === "other") return "注文のメールではなかった";
  if (result.duplicate) return "もうある注文だった";
  return `下書き #${String(result.draftId)} を作った（${String(result.lines)}行${Number(result.dropped) > 0 ? `・${String(result.dropped)}行は入れなかった` : ""}）`;
}

export const metadata: Metadata = { title: "ローカルLLM" };

export default function AiSettingsPage() {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">ローカルLLM</h1>
      <Suspense fallback={<Loading />}>
        <Settings />
      </Suspense>
    </main>
  );
}

const STATUS: Record<string, [string, "gray" | "blue" | "green" | "amber" | "red"]> = {
  queued: ["待ち", "amber"],
  claimed: ["実行中", "blue"],
  done: ["完了", "green"],
  failed: ["失敗", "red"],
};

async function Settings() {
  await requireManager("/settings/ai");
  const [workers, pin, jobs, health] = await Promise.all([listWorkers(), getLocalModel(), listRecentJobs(), localHealth()]);
  return (
    <>
      <p className="text-sm text-stone-700">
        個人情報を含む AI の仕事は、事務所の GPU サーバー（worker）が {brandName()} に取りに来て、サーバーの中の Ollama で動かします。サーバーに外から入る口は作りません。
        呼び出しはすべて、モデルとその ID・プロンプトの版と一緒に記録します。
      </p>

      <Card title="使うモデル" aside="固定したモデルとちがう worker には仕事を渡しません">
        <div className="px-5 py-4 text-sm">
          {pin ? (
            <p>
              <span className="font-mono font-bold">{pin.model}</span>（ID <span className="font-mono">{pin.digest.slice(0, 12)}</span>）　{ymdHm(pin.pinnedAt)} に固定
            </p>
          ) : (
            <p className="text-amber-900">まだ固定していません。worker が一度取りに来たら、下の一覧で「このモデルに固定する」を押してください。</p>
          )}
        </div>
      </Card>

      <Card title="サーバー（worker）" aside={health.lastSeenAt ? `最後に来た：${ymdHm(health.lastSeenAt)}` : "まだ来ていません"}>
        <div className="flex flex-col gap-4 px-5 py-4">
          {workers.length > 0 && (
            <ul className="flex flex-col divide-y divide-stone-100">
              {workers.map((w) => {
                const reported = w.lastModel && w.lastModelDigest ? { model: w.lastModel, digest: w.lastModelDigest } : null;
                const matches = pin && reported ? modelMatches(pin, reported) : false;
                return (
                  <li key={w.id} className={`flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm ${w.revokedAt ? "opacity-50" : ""}`}>
                    <span className="font-mono font-bold">{w.name}</span>
                    {w.revokedAt ? <Tag tone="gray">止めた</Tag> : null}
                    <span className="text-stone-600">最後に来た：{w.lastSeenAt ? ymdHm(w.lastSeenAt) : "まだ"}</span>
                    {reported && (
                      <span>
                        <span className="font-mono">{reported.model}</span>（<span className="font-mono">{reported.digest.slice(0, 12)}</span>）・worker {w.lastVersion}
                        {w.lastGpuShare !== null && (
                          <span className="ml-2">
                            {w.lastGpuShare >= GPU_SHARE_OK ? (
                              <Tag tone="green">GPU で動いている</Tag>
                            ) : (
                              <Tag tone="red">GPU に {Math.round(w.lastGpuShare * 100)}%（遅い）</Tag>
                            )}
                          </span>
                        )}
                        {pin && <span className="ml-2">{matches ? <Tag tone="green">固定と同じ</Tag> : <Tag tone="red">固定とちがう</Tag>}</span>}
                      </span>
                    )}
                    {!w.revokedAt && (
                      <span className="ml-auto flex gap-2">
                        {reported && !matches && (
                          <AiButton op="pin" id={w.id}>
                            このモデルに固定する
                          </AiButton>
                        )}
                        <AiButton op="revoke" id={w.id} tone="danger">
                          止める
                        </AiButton>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <IssueWorkerForm />
          <p className="text-xs text-stone-500">合言葉をなくしたり漏れたりしたら、「止める」を押してから、別の名前で登録し直してください。</p>
        </div>
      </Card>

      <Card title="仕事" aside="新しい順、30件">
        <div className="flex flex-col gap-3 px-5 py-4">
          <AiButton op="ping" tone="primary">
            動作確認の仕事を積む
          </AiButton>
          <p className="text-xs text-stone-500">作ったダミーの問い合わせ（配送の質問）を分類させます。結果が「配送（正しい）」なら、取りに来る・呼ぶ・返すまで動いています。答えは10トークンほどなので、書いたトークンがずっと多いときは、裏で考えています。</p>
          {jobs.length > 0 && (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-stone-300 text-left text-stone-600">
                  <th className="py-1 pr-3 font-medium">積んだ</th>
                  <th className="py-1 pr-3 font-medium">種類</th>
                  <th className="py-1 pr-3 font-medium">状態</th>
                  <th className="py-1 pr-3 font-medium">結果</th>
                  <th className="py-1 pr-3 text-right font-medium">かかった時間</th>
                  <th className="py-1 text-right font-medium">書いたトークン</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id} className="border-b border-stone-100 last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap">{ymdHm(j.createdAt)}</td>
                    <td className="py-2 pr-3">
                      {j.kind === "ping" ? (
                        "動作確認"
                      ) : j.kind === "read_document" && j.subjectType === "document" ? (
                        <Link href={`/documents/${j.subjectId}`} className="text-blue-800 underline">
                          書類 #{j.subjectId} の読み取り
                        </Link>
                      ) : j.kind === "read_order_mail" ? (
                        <Link href="/settings/gmail" className="text-blue-800 underline">
                          読めなかったメールの読み取り
                        </Link>
                      ) : j.kind === "classify_mail" && j.subjectType === "conversation" ? (
                        <Link href={`/inbox?ch=gmail&id=${j.subjectId}`} className="text-blue-800 underline">
                          受信箱のメールの仕分け
                        </Link>
                      ) : j.kind === "draft_reply" && j.subjectType === "conversation" ? (
                        <Link href={`/inbox?id=${j.subjectId}`} className="text-blue-800 underline">
                          受信箱の返信の下書き
                        </Link>
                      ) : (
                        j.kind
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <Tag tone={STATUS[j.status]?.[1] ?? "gray"}>{STATUS[j.status]?.[0] ?? j.status}</Tag>
                      {j.attempts > 1 && <span className="ml-1 text-xs text-stone-500">{j.attempts}回目</span>}
                    </td>
                    <td className="py-2 pr-3">
                      {j.kind === "ping" && j.result
                        ? `${j.result.category === "delivery" ? "配送" : String(j.result.category)}（${j.result.correct ? "正しい" : "ちがう"}）`
                        : j.kind === "read_document" && j.result
                          ? filledLabel(j.result)
                          : j.kind === "read_order_mail" && j.result
                            ? orderMailLabel(j.result)
                            : j.kind === "classify_mail" && j.result
                              ? j.result.excluded
                                ? `営業メールとして外した（${String(j.result.category)}）`
                                : `残した（${String(j.result.category)}）`
                              : j.kind === "draft_reply" && j.result
                              ? j.result.saved
                                ? `下書きを入れた（${Number(j.result.chars)}文字）`
                                : `入れなかった（${String(j.result.reason ?? "")}）`
                              : (j.error ?? "—")}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono">{j.latencyMs === null ? "—" : `${(j.latencyMs / 1000).toFixed(1)}秒`}</td>
                    <td className="py-2 text-right font-mono">{j.outputTokens ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </>
  );
}
