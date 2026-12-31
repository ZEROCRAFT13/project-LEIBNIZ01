"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import { startBenchmarkAction, type BenchStartState } from "@/app/inspection/actions";

type Props = { mgmtNo: string; state: "waiting" | "running" | "expired" | "finished" | null; finishedAt: string | null; partWarnings: string[] };

const REFRESH_MS = 20_000;

// ②の自動検査：コードを出し、検査するPCから結果が届くのを待つ。待っている間は、画面を20秒ごとに読み直す（書きかけの欄は消えない）
export function BenchmarkPanel({ mgmtNo, state, finishedAt, partWarnings }: Props) {
  const router = useRouter();
  const [started, action, pending] = useActionState<BenchStartState, FormData>(startBenchmarkAction, null);
  const waiting = state === "waiting" || state === "running";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [waiting, router]);

  return (
    <section aria-labelledby="auto-title" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white p-4">
      <h2 id="auto-title" className="font-bold">
        自動検査
      </h2>
      {started && !started.ok && (
        <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
          {started.message}
        </p>
      )}
      {state === null && <p className="text-sm text-stone-700">検査するPCで検査アプリを動かすと、温度や点数がここに届きます。使わずに、下の欄へ手で入れることもできます。</p>}
      {state === "waiting" && (
        <div role="status" className="flex flex-col gap-1 text-sm">
          {started?.ok ? (
            <>
              <p>検査するPCの検査アプリに、このコードを入れてください（15分・1回だけ使えます）。</p>
              <p className="font-mono text-4xl font-bold tracking-widest">{started.code}</p>
            </>
          ) : (
            <p>コードを入れるのを待っています。コードが分からなくなったら、新しいコードを出してください。</p>
          )}
        </div>
      )}
      {state === "running" && (
        <p role="status" className="rounded-md bg-blue-100 px-3 py-2 text-sm text-blue-950">
          検査中です。終わると、結果がこの画面に出ます。
        </p>
      )}
      {state === "expired" && <p className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">結果が届かないまま、期限が切れました。もう一度始めてください。</p>}
      {state === "finished" && (
        <p role="status" className="rounded-md bg-green-100 px-3 py-2 text-sm text-green-950">
          ✓ 結果が届きました（{finishedAt}）。下の欄に入っています。確かめて、合格か不合格かを選んでください。
        </p>
      )}
      {partWarnings.length > 0 && (
        <div role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">
          <p className="font-bold">組立で登録した部品と、PC から読んだ部品がちがいます。確かめてください。</p>
          <ul className="list-disc pl-5">
            {partWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <form action={action}>
        <input type="hidden" name="mgmtNo" value={mgmtNo} />
        <button
          disabled={pending}
          className={`h-11 rounded-md px-4 text-sm font-bold disabled:opacity-50 ${state === null || state === "expired" ? "bg-blue-800 text-white" : "border border-stone-400 bg-white text-stone-800"}`}
        >
          {state === null || state === "expired" ? "自動検査を始める" : state === "finished" ? "もう一度はじめから測る" : "新しいコードを出す（今のコードと検査は取り消す）"}
        </button>
      </form>
    </section>
  );
}
