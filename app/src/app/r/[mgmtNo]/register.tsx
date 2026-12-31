"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Card } from "@/components/ui";
import type { RegistrationView } from "@/lib/product-page";
import { REQUEST_REASON_LABEL, type RequestReason } from "@/lib/registration-calc";
import { registerAction, requestAction, sendCodeAction, signOutAction, statusAction, verifyCodeAction, type Me } from "./actions";

// 製品登録：メールの確認コード → 注文番号（FBA で届いた分だけ） → 結果。
// 注文番号で登録できない方は、同じ本人確認のあとに申し込み、人が確かめる（mode が old_label・transfer なら、はじめから申し込み）。
// レビューのお願い・割引・直販への誘導・販促メールの登録は、ここに足さない（仕様書 F4）。

const MESSAGE: Record<Exclude<Awaited<ReturnType<typeof registerAction>>, "registered" | "pending" | "signed_out">, string> = {
  order_required: "注文番号を、3桁-7桁-7桁の数字で入れてください。",
  mismatch: "注文番号を確かめられませんでした。Amazon の注文履歴で、この製品の注文番号を確かめて、もう一度入れてください。",
  too_many: "続けて確かめられなかったので、しばらく止めています。1時間ほどおいて、もう一度お試しください。",
  expired: "製品登録の期限（発送日から1か月）を過ぎているため、登録できません。基本の保証は、そのままお使いいただけます。",
  needs_person: "この製品は、こちらで確かめてからの登録になります。下から申し込んでください。",
  not_shipped: "この製品は、まだ登録できません。",
  not_found: "製品シリアルが合いません。ページを開き直してください。",
  closed: "いまは製品登録を受け付けていません。",
};
const FAILED = "送れませんでした。通信を確かめて、もう一度お試しください。";

const input = "min-h-12 w-full rounded-md border border-[#cfcfc8] bg-white px-3 text-lg";
const primary = "inline-flex min-h-12 items-center justify-center rounded-md border border-blue-800 bg-blue-800 px-4 font-medium text-white disabled:opacity-60";
const plain = "self-start text-sm text-blue-800 underline disabled:opacity-60";

type Props = { mode: "order" | "old_label" | "transfer"; mgmtNo: string; serial: string | null; view: RegistrationView | null; me: Me; reload: () => void };

export function RegisterCard({ mode, mgmtNo, serial, view, me, reload }: Props) {
  const first = mode === "order" ? "order" : "request";
  const [step, setStep] = useState<"email" | "code" | "order" | "request">(me ? first : "email");
  const [request, setRequest] = useState(me?.request ?? "none");
  const [reason, setReason] = useState<RequestReason | "">(mode === "order" ? "" : mode);
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [code, setCode] = useState("");
  const [orderNo, setOrderNo] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<string>) =>
    start(async () => {
      try {
        setError(await fn());
      } catch {
        setError(FAILED);
      }
    });

  const send = () =>
    run(async () => {
      const r = await sendCodeAction(mgmtNo, serial, email);
      if (!r.ok) return r.message;
      setCode("");
      setStep("code");
      return "";
    });
  const verify = () =>
    run(async () => {
      const r = await verifyCodeAction(mgmtNo, serial, email, code, agreed);
      if (!r.ok) return r.message;
      const now = await statusAction(mgmtNo, serial);
      if (now?.mine) reload();
      setRequest(now?.request ?? "none");
      setStep(first);
      return "";
    });
  const register = () =>
    run(async () => {
      const r = await registerAction(mgmtNo, serial ?? "", orderNo);
      if (r === "signed_out") {
        setStep("email");
        return "時間がたったので、もう一度メールアドレスを確かめてください。";
      }
      if (r === "needs_person") setStep("request");
      if (r !== "registered" && r !== "pending") return MESSAGE[r];
      reload();
      return "";
    });
  const apply = () =>
    run(async () => {
      const r = await requestAction(mgmtNo, serial, reason, orderNo);
      if (r === "signed_out") {
        setStep("email");
        return "時間がたったので、もう一度メールアドレスを確かめてください。";
      }
      if (!r.ok) return r.message;
      setRequest("open");
      return "";
    });
  const signOut = () =>
    run(async () => {
      await signOutAction();
      setRequest("none");
      setStep("email");
      return "";
    });

  return (
    <Card title="製品登録">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (step === "email") send();
          else if (step === "code") verify();
          else if (step === "order") register();
          else apply();
        }}
        className="flex flex-col gap-4 px-5 py-4 leading-7"
      >
        {view?.state === "pending" && (
          <p role="status" className="font-medium">
            登録を受け付けました。Amazon の発送の記録と照らして確かめています。1日ほどたってから、このページをもう一度開いてください。注文番号を間違えたときは、下で入れ直せます。
          </p>
        )}
        {view?.state === "failed" && <p className="font-medium">前に入れた注文番号では、登録できませんでした。注文番号を確かめて、もう一度お試しください。</p>}
        {view?.state === "none" && <p>{view.extension ? `登録すると、保証が${view.extension}延びます。` : ""}登録できるのは、発送日から1か月以内です。</p>}

        {mode === "transfer" && <p>前の方の登録を、こちらで確かめてから移します。保証の期限は変わりません。</p>}
        {mode === "old_label" && <p>こちらで確かめてから登録します。登録できるのは、発送日から1か月以内です。</p>}
        {request === "open" && step !== "email" && step !== "code" && (
          <p role="status" className="font-medium">
            申し込みを受けました。こちらで確かめています。確かめるために、メールをお送りすることがあります。結果は、このページで見られます。
          </p>
        )}
        {request === "rejected" && step === "request" && <p className="font-medium">前の申し込みでは、登録できませんでした。ご不明な点は、ご購入になった店舗の窓口へお問い合わせください。</p>}

        {step === "email" && (
          <>
            <label className="flex flex-col gap-1.5">
              <span className="font-bold">メールアドレス</span>
              <span className="text-sm leading-6 text-stone-600">6桁の確認コードを送ります。</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" className={input} />
            </label>
            <label className="flex items-start gap-2.5 text-sm leading-6">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required className="mt-1 size-5 shrink-0" />
              <span>
                <Link href="/r/privacy" target="_blank" className="text-blue-800 underline">
                  個人情報の取り扱い
                </Link>
                に同意します
              </span>
            </label>
            <button type="submit" disabled={pending} className={primary}>
              {pending ? "送っています…" : "確認コードを送る"}
            </button>
          </>
        )}

        {step === "code" && (
          <>
            <label className="flex flex-col gap-1.5">
              <span className="font-bold">確認コード</span>
              <span className="break-words text-sm leading-6 text-stone-600">{email} に送りました。届いた6桁の数字を、10分以内に入れてください。</span>
              <input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" maxLength={10} className={`${input} font-mono tracking-widest`} />
            </label>
            <button type="submit" disabled={pending} className={primary}>
              {pending ? "確かめています…" : "次へ"}
            </button>
            <p className="text-sm leading-6 text-stone-600">届かないときは、迷惑メールのフォルダも見てください。</p>
            <button type="button" disabled={pending} onClick={() => setStep("email")} className={plain}>
              アドレスを直す・もう一度送る
            </button>
          </>
        )}

        {step === "order" && (
          <>
            {view?.needsOrderNo && (
              <label className="flex flex-col gap-1.5">
                <span className="font-bold">Amazon の注文番号</span>
                <span className="text-sm leading-6 text-stone-600">Amazon の「注文履歴」にある、3桁-7桁-7桁の数字です。</span>
                <input value={orderNo} onChange={(e) => setOrderNo(e.target.value)} required inputMode="numeric" autoComplete="off" maxLength={40} placeholder="000-0000000-0000000" className={`${input} font-mono`} />
              </label>
            )}
            <button type="submit" disabled={pending} className={primary}>
              {pending ? "確かめています…" : "この製品を登録する"}
            </button>
            {request !== "open" && (
              <button type="button" disabled={pending} onClick={() => setStep("request")} className={plain}>
                注文番号が分からない方・ギフトや中古で手に入れた方
              </button>
            )}
          </>
        )}

        {step === "request" && request !== "open" && (
          <>
            {mode === "order" && (
              <label className="flex flex-col gap-1.5">
                <span className="font-bold">理由</span>
                <select value={reason} onChange={(e) => setReason(e.target.value as RequestReason)} required className={input}>
                  <option value="">選んでください</option>
                  {(["gift", "no_order_no", "transfer", "other"] as const).map((x) => (
                    <option key={x} value={x}>
                      {REQUEST_REASON_LABEL[x]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {mode !== "transfer" && (
              <label className="flex flex-col gap-1.5">
                <span className="font-bold">Amazon の注文番号（分かれば）</span>
                <input value={orderNo} onChange={(e) => setOrderNo(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={40} placeholder="000-0000000-0000000" className={`${input} font-mono`} />
              </label>
            )}
            <button type="submit" disabled={pending} className={primary}>
              {pending ? "送っています…" : "確かめてもらう"}
            </button>
            {mode === "order" && (
              <button type="button" disabled={pending} onClick={() => setStep("order")} className={plain}>
                戻る
              </button>
            )}
          </>
        )}
        {(step === "order" || step === "request") && (
          <button type="button" disabled={pending} onClick={signOut} className={plain}>
            別のメールアドレスを使う
          </button>
        )}
        {error && (
          <p role="alert" className="text-sm leading-6 text-[#8a1c12]">
            {error}
          </p>
        )}
      </form>
    </Card>
  );
}
