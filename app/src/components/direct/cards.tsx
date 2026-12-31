import { ApproveMailTextButton, NoticeForm, ResendButton, ResolveNoticeButton } from "@/components/direct/forms";
import { Card, Tag } from "@/components/ui";
import { customerBrandName } from "@/lib/brand";
import { ymdHm } from "@/lib/format";
import { MAIL_TEXT_VERSION, orderMail, orderMailLabel, sampleMailData, type OrderMailKind } from "@/lib/order-mail-calc";
import { listOrderMails, listOrderNotices } from "@/lib/order-notices";
import { codeMail } from "@/lib/pii/customer-login-calc";
import { noticeMail } from "@/lib/pii/page-inquiry-calc";

// 直販の注文の画面のカード（呼ぶ側で requireManager を先に通す）

/** 問題が発生したとき。Amazon の自社出荷では社内の記録だけ */
export async function NoticeCard({ orderId, open, direct }: { orderId: number; open: boolean; direct: boolean }) {
  const notices = await listOrderNotices(orderId);
  const current = notices.find((n) => !n.resolvedAt);
  if (!open && notices.length === 0) return null;
  return (
    <Card title="問題が発生したとき" aside={direct ? "お客様のページとメールに出ます" : "社内の記録だけ（お客様には出ません）"}>
      <div className="flex flex-col gap-4 p-5">
        {!direct && (
          <p className="rounded-md bg-amber-100 px-3 py-2 text-sm leading-6 text-amber-950">
            出荷が遅れるときは、セラーセントラルから購入者に連絡してください。在庫切れを理由に、購入者へ取り消しを頼むことはできません。
          </p>
        )}
        {current ? (
          <>
            <div className="rounded-md bg-amber-50 px-4 py-3 text-sm leading-6">
              <p className="whitespace-pre-line break-words">{current.body}</p>
              <p className="mt-1 text-xs text-stone-600">
                {ymdHm(current.postedAt)} {current.postedBy}
                {current.shipBy && `・新しい発送予定日 ${current.shipBy}`}
              </p>
            </div>
            <ResolveNoticeButton orderId={orderId} />
          </>
        ) : open ? (
          <details>
            <summary className="cursor-pointer text-sm text-blue-800">{direct ? "お客様にお知らせを出す" : "問題を記録する"}</summary>
            <div className="mt-3">
              <NoticeForm orderId={orderId} direct={direct} />
            </div>
          </details>
        ) : null}
        {notices.some((n) => n.resolvedAt) && (
          <ul className="flex flex-col gap-2 text-sm text-stone-600">
            {notices.filter((n) => n.resolvedAt).map((n) => (
              <li key={n.id} className="whitespace-pre-line break-words">
                {ymdHm(n.postedAt)}（解決 {ymdHm(n.resolvedAt)}）：{n.body}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/** お客様へのメールの記録と、もう一度送るボタン */
export async function MailCard({ orderId, kinds, blocker }: { orderId: number; kinds: OrderMailKind[]; blocker: string | null }) {
  const mails = await listOrderMails(orderId);
  return (
    <Card title="お客様へのメール">
      <div className="flex flex-col gap-4 p-5 text-sm">
        {blocker && <p className="rounded-md bg-amber-100 px-3 py-2 text-amber-950">いまはメールを送れません：{blocker}。</p>}
        {mails.length === 0 ? (
          <p className="text-stone-600">まだ送っていません。</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {mails.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3">
                <Tag tone={m.ok ? "green" : m.ok === false ? "red" : "amber"}>{m.ok ? "送れた" : m.ok === false ? "送れなかった" : "結果が分からない"}</Tag>
                <span>{orderMailLabel[m.kind]}</span>
                <span className="text-stone-600">
                  {ymdHm(m.at)} {m.by}
                </span>
              </li>
            ))}
          </ul>
        )}
        {!blocker && kinds.map((k) => <ResendButton key={k} orderId={orderId} kind={k} label={`${orderMailLabel[k]}のメールを${mails.some((m) => m.kind === k && m.ok) ? "もう一度" : ""}送る`} />)}
      </div>
    </Card>
  );
}

/** お客様へのメールの文面。代表が確かめて認めるまで、メールは送らない */
export function MailTextCard({ approved, ceo }: { approved: boolean; ceo: boolean }) {
  const d = sampleMailData(customerBrandName());
  const mails = [
    ...(["confirmed", "shipped", "notice"] as const).map((k) => ({ name: orderMailLabel[k], ...orderMail(k, d) })),
    { name: "お問い合わせの確認コード（お客様がページで頼んだとき、注文のアドレスに自動で送る）", ...codeMail(d.brand, "123456", "ご注文のページ") },
    { name: "お問い合わせに返信したお知らせ", ...noticeMail(d.brand, d.url, "ご注文のページ") },
  ];
  return (
    <Card title="お客様へのメールの文面" aside={approved ? "確かめ済み" : "代表がまだ確かめていません（メールは送りません）"}>
      <div className="flex flex-col gap-3 p-5 text-sm">
        {mails.map((m) => (
          <details key={m.name}>
            <summary className="cursor-pointer font-medium">{m.name}</summary>
            <div className="mt-2 rounded-md border border-stone-300 px-4 py-3 leading-6">
              <p className="font-bold">{m.subject}</p>
              <p className="mt-2 whitespace-pre-line break-words">{m.body}</p>
            </div>
          </details>
        ))}
        {!approved && ceo && <ApproveMailTextButton version={MAIL_TEXT_VERSION} />}
      </div>
    </Card>
  );
}
