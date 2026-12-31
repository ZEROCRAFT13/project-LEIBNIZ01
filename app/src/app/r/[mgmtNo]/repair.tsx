"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Card } from "@/components/ui";
import { yen } from "@/lib/format";
import { carrierLabel, label } from "@/lib/labels";
import { customerStatus, repairSteps, SYMPTOMS } from "@/lib/repair-calc";
import { answerEstimateAction, cancelRepairAction, repairAction, requestRepairAction, saveAddressAction, type RepairView } from "./actions";
import { AddressForm } from "./address";
import { EmailLogin } from "./login";
import { FAILED, input, plain, primary } from "./style";

type Run = (act: () => Promise<{ ok: true } | { ok: false; message: string }>) => Promise<boolean>;

/** 修理：メールアドレスを確かめた方が申し込み、返送までの様子を見る。見積への返事もここで受ける */
export function RepairCard({ mgmtNo, serial, signedIn, reload }: { mgmtNo: string; serial: string | null; signedIn: boolean; reload: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <Card title="修理">
      <div className="flex flex-col gap-4 px-5 py-4 leading-7">
        {signedIn ? (
          <Repair mgmtNo={mgmtNo} serial={serial} />
        ) : (
          <>
            <p>故障したときは、ここから修理を申し込めます。お返しするまでの様子も、このページで見られます。</p>
            {asking ? (
              <EmailLogin mgmtNo={mgmtNo} serial={serial} onDone={reload} />
            ) : (
              <button type="button" onClick={() => setAsking(true)} className={primary}>
                修理を申し込む・様子を見る
              </button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function Repair({ mgmtNo, serial }: { mgmtNo: string; serial: string | null }) {
  const [view, setView] = useState<RepairView | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const load = async () => setView(await repairAction(mgmtNo, serial));
  useEffect(() => {
    start(() => load().catch(() => setError("修理の様子を読み込めませんでした。ページを開き直してください。")));
    // 開いたときに1回だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const run: Run = (act) =>
    new Promise((resolve) =>
      start(async () => {
        try {
          const r = await act();
          setError(r.ok ? "" : r.message);
          if (r.ok) await load();
          resolve(r.ok);
        } catch {
          setError(FAILED);
          resolve(false);
        }
      }),
    );

  return (
    <>
      {view?.repair && <Status mgmtNo={mgmtNo} serial={serial} r={view.repair} address={view.address} pending={pending} run={run} />}
      {view && view.refusal === null && <Request mgmtNo={mgmtNo} serial={serial} pending={pending} run={run} again={view.repair !== null} />}
      {view && !view.repair && view.refusal && <p>{view.refusal}</p>}
      {!view && !error && <p className="text-sm text-stone-600">読み込んでいます…</p>}
      {error && (
        <p role="alert" className="text-sm leading-6 text-[#8a1c12]">
          {error}
        </p>
      )}
    </>
  );
}

const Box = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="rounded-md border border-stone-300 px-4 py-3">
    <h3 className="text-sm font-bold">{title}</h3>
    <div className="whitespace-pre-line break-words">{children}</div>
  </section>
);

function Status({ mgmtNo, serial, r, address, pending, run }: { mgmtNo: string; serial: string | null; r: NonNullable<RepairView["repair"]>; address: RepairView["address"]; pending: boolean; run: Run }) {
  const s = customerStatus(r);
  const steps = repairSteps(r);
  const [sure, setSure] = useState<"agree" | "decline" | "cancel" | null>(null);
  const act = () => run(() => (sure === "cancel" ? cancelRepairAction(mgmtNo, serial) : answerEstimateAction(mgmtNo, serial, sure === "agree", r.amount ?? 0)));
  const confirmText = { agree: `${yen(r.amount)}（税込）で修理を依頼します。よろしいですか？`, decline: "修理をせずに、製品をお返しします。よろしいですか？", cancel: "修理のお申し込みを取り消します。よろしいですか？" };
  return (
    <>
      <div role="status">
        <p className="text-xl font-bold">{s.title}</p>
        <p>{s.next}</p>
        <p className="text-sm text-stone-600">症状：{r.symptom}</p>
      </div>
      {r.status === "awaiting_arrival" && r.instructions && <Box title="送り先と送り方">{r.instructions}</Box>}
      {!["received", "returned", "cancelled"].includes(r.status) && <AddressForm saved={address} pending={pending} onSave={(a) => run(() => saveAddressAction(mgmtNo, serial, a))} />}
      {r.estimate && r.amount !== null && r.status !== "cancelled" && (
        <Box title="お見積もり">
          <span className="block text-xl font-bold">{yen(r.amount)}（税込）</span>
          {r.estimate}
        </Box>
      )}
      {r.result && r.status === "returned" && <Box title="直した内容">{r.result}</Box>}
      {r.status === "returned" && r.trackingNo && (
        <Box title="お荷物">
          {label(carrierLabel, r.carrier ?? "")}　送り状番号 {r.trackingNo}
        </Box>
      )}
      {sure ? (
        <div className="flex flex-col gap-3 rounded-md bg-stone-100 px-4 py-3">
          <p className="font-bold">{confirmText[sure]}</p>
          <button type="button" disabled={pending} onClick={() => { act(); setSure(null); }} className={primary}>
            はい
          </button>
          <button type="button" disabled={pending} onClick={() => setSure(null)} className={plain}>
            やめる
          </button>
        </div>
      ) : (
        <>
          {steps.includes("agree") && (
            <>
              <button type="button" disabled={pending} onClick={() => setSure("agree")} className={primary}>
                この内容で修理を依頼する
              </button>
              <button type="button" disabled={pending} onClick={() => setSure("decline")} className={plain}>
                修理をせずに返してもらう
              </button>
            </>
          )}
          {steps.includes("cancel") && (
            <button type="button" disabled={pending} onClick={() => setSure("cancel")} className={plain}>
              お申し込みを取り消す
            </button>
          )}
        </>
      )}
    </>
  );
}

function Request({ mgmtNo, serial, pending, run, again }: { mgmtNo: string; serial: string | null; pending: boolean; run: Run; again: boolean }) {
  const [symptom, setSymptom] = useState("");
  const [text, setText] = useState("");
  const form = (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => requestRepairAction(mgmtNo, serial, symptom, text));
      }}
      className="flex flex-col gap-3"
    >
      <p>お申し込みのあと、送り方をご案内します。ご案内があるまで、製品は送らずにお待ちください。</p>
      <label className="flex flex-col gap-1.5">
        <span className="font-bold">症状</span>
        <select value={symptom} onChange={(e) => setSymptom(e.target.value)} required className={input}>
          <option value="">選んでください</option>
          {SYMPTOMS.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="font-bold">くわしい様子</span>
        <span className="text-sm leading-6 text-stone-600">いつから・どんなときに起きるか、試したことを書いてください。パスワードは書かないでください。</span>
        <textarea value={text} onChange={(e) => setText(e.target.value)} required rows={5} maxLength={1900} className={`${input} py-2 text-base leading-7`} />
      </label>
      <p className="text-sm leading-6 text-stone-700">焦げたにおい・煙・水ぬれがあるときは、電源を抜いて、使わないでください。</p>
      <button type="submit" disabled={pending} className={primary}>
        {pending ? "お待ちください…" : "修理を申し込む"}
      </button>
    </form>
  );
  if (!again) return form;
  return (
    <details>
      <summary className="cursor-pointer text-sm text-blue-800 underline">もう一度、修理を申し込む</summary>
      <div className="mt-3">{form}</div>
    </details>
  );
}
