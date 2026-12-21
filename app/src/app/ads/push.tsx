"use client";

import { useEffect, useState, useTransition } from "react";
import { pushSubscribeAction, pushTestAction, pushUnsubscribeAction } from "./actions";

const btn = "inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium disabled:opacity-60";

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

/** この端末で至急の知らせ（セールの ToDo）を受け取る。iPhone はホーム画面に追加したアプリから */
export function PushControl({ publicKey, devices }: { publicKey: string | null; devices: number }) {
  const [state, setState] = useState<"checking" | "unsupported" | "off" | "on">("checking");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const supported = !!publicKey && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
    (supported ? navigator.serviceWorker.register("/sw.js") : Promise.reject(new Error("unsupported")))
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        setEndpoint(sub?.endpoint ?? null);
        setState(sub ? "on" : "off");
      })
      .catch(() => setState("unsupported"));
  }, [publicKey]);

  const turnOn = () =>
    start(async () => {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          setMsg({ ok: false, message: "知らせが許可されませんでした。ブラウザ（端末）の設定で、このサイトの通知を許可してください。" });
          return;
        }
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey!) });
        const r = await pushSubscribeAction(sub.toJSON(), navigator.userAgent.slice(0, 100));
        setMsg(r);
        if (r?.ok) {
          setEndpoint(sub.endpoint);
          setState("on");
        }
      } catch {
        setMsg({ ok: false, message: "この端末では受け取れませんでした。iPhone は、Safari の共有から「ホーム画面に追加」したアプリで開いてください。" });
      }
    });

  const turnOff = () =>
    start(async () => {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      await sub?.unsubscribe();
      const r = await pushUnsubscribeAction(endpoint ?? sub?.endpoint ?? "");
      setMsg(r);
      setEndpoint(null);
      setState("off");
    });

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-stone-300 bg-white px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-bold">スマホへの至急の知らせ</span>
        <span className="text-xs text-stone-600">セールの予算の承認・終わり・始められなかったときに、5分以内に知らせます（受け取る端末 {devices}台）。</span>
      </div>
      {state === "unsupported" && (
        <p className="text-xs leading-5 text-stone-700">
          {publicKey ? "この端末・ブラウザでは受け取れません。iPhone は、Safari の共有から「ホーム画面に追加」したアプリで開いてください。" : "この環境には知らせの鍵がありません。"}
        </p>
      )}
      {(state === "off" || state === "on") && (
        <div className="flex flex-wrap items-center gap-2">
          {state === "off" ? (
            <button type="button" onClick={turnOn} disabled={pending} className={btn}>
              この端末で受け取る
            </button>
          ) : (
            <>
              <span className="text-xs text-[#1d5b2a]">この端末で受け取っています。</span>
              <button type="button" onClick={() => start(async () => setMsg(await pushTestAction()))} disabled={pending} className={btn}>
                試しに送る
              </button>
              <button type="button" onClick={turnOff} disabled={pending} className={btn}>
                この端末ではやめる
              </button>
            </>
          )}
        </div>
      )}
      {msg && <p role="status" className={`text-xs ${msg.ok ? "text-[#1d5b2a]" : "text-[#8a1c12]"}`}>{msg.message}</p>}
    </div>
  );
}
