"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";

// スマホの撮影用のページ。開いている間、PC の合図を聞き、合図が来たら写真用の画質（動画の1コマではない）で撮って送る。
//   ・映像を押すと、そこにピントを合わせる。「自動に戻す」で、カメラまかせに戻る
//   ・画面を離れたらカメラを止め、合図も聞かない（PC には「開いていません」と出る）

type Status = { tone: "wait" | "ok" | "error"; text: string };

// TypeScript の型にまだない、カメラのピントの設定
type FocusCapabilities = MediaTrackCapabilities & { focusMode?: string[]; pointsOfInterest?: unknown };
const focusConstraints = (c: { focusMode: string; pointsOfInterest: { x: number; y: number }[] }) =>
  ({ advanced: [c] }) as unknown as MediaTrackConstraints;

type PhotoCapture = {
  takePhoto(settings?: { imageWidth?: number; imageHeight?: number }): Promise<Blob>;
  getPhotoCapabilities(): Promise<{ imageWidth?: { max: number }; imageHeight?: { max: number } }>;
};
declare const ImageCapture: { new (track: MediaStreamTrack): PhotoCapture } | undefined;

const READY: Status = { tone: "wait", text: "PC で「撮る」を押すと、ここで撮ります。" };
const POLL_MS = 1_000;
const SHOT_TIMEOUT_MS = 15_000;

const withTimeout = <T,>(work: Promise<T>) =>
  Promise.race([work, new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), SHOT_TIMEOUT_MS))]);

async function takeBest(track: MediaStreamTrack): Promise<Blob> {
  if (typeof ImageCapture === "undefined") throw new Error("ImageCapture");
  const capture = new ImageCapture(track);
  const can = await withTimeout(capture.getPhotoCapabilities());
  const size = can.imageWidth?.max && can.imageHeight?.max ? { imageWidth: can.imageWidth.max, imageHeight: can.imageHeight.max } : undefined;
  return withTimeout(capture.takePhoto(size));
}

export function PhoneCamera() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [status, setStatus] = useState<Status>({ tone: "wait", text: "カメラを開いています…" });
  const [focus, setFocus] = useState<{ x: number; y: number } | null>(null);
  const [canFocus, setCanFocus] = useState(false);

  useEffect(() => {
    let run = 0; // 開き直すたびに増やす。前の回の続きは、番号がちがうので止まる
    let lock: WakeLockSentinel | null = null;

    const close = () => {
      run++;
      trackRef.current?.stop();
      trackRef.current = null;
      void lock?.release().catch(() => {});
      lock = null;
    };

    const answer = async (id: string, track: MediaStreamTrack) => {
      setStatus({ tone: "wait", text: "撮っています…動かさないでください。" });
      const photo = await takeBest(track).catch(() => null);
      const r = await fetch(`/documents/camera/shots/${id}`, { method: "PUT", body: photo ?? undefined });
      if (!photo || !r.ok) setStatus({ tone: "error", text: "撮れませんでした。PC でもう一度「撮る」を押してください。" });
      else setStatus({ tone: "ok", text: "✓ PC に送りました。次の書類を置いてください。" });
    };

    const open = async () => {
      const mine = ++run;
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        });
      } catch {
        if (mine === run) setStatus({ tone: "error", text: "カメラを使えません。ブラウザの設定でカメラを許可し、USB の「ウェブカメラ」は切ってから、このページを開き直してください。" });
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (mine !== run || !videoRef.current) return track.stop();
      trackRef.current = track;
      videoRef.current.srcObject = stream;
      const can = track.getCapabilities?.() as FocusCapabilities | undefined;
      setCanFocus(!!can?.pointsOfInterest && can.focusMode?.includes("single-shot") === true);
      setFocus(null);
      setStatus(READY);
      // 置いている間に画面が消えないようにする（使えないブラウザでは、スマホの設定で消えないようにしてもらう）
      const wake = await navigator.wakeLock?.request("screen").catch(() => null);
      if (mine === run) lock = wake ?? null;
      else void wake?.release().catch(() => {});

      let offline = false;
      while (mine === run) {
        try {
          const r = await fetch("/documents/camera/shots/next", { method: "POST" });
          if (mine !== run) return;
          if (r.status === 401) {
            setStatus({ tone: "error", text: "ログインが切れました。このページを開き直してください。" });
            return;
          }
          if (!r.ok) throw new Error(String(r.status));
          if (offline) setStatus(READY);
          offline = false;
          const { id } = (await r.json()) as { id: string | null };
          if (id && mine === run) await answer(id, track);
        } catch {
          offline = true;
          if (mine === run) setStatus({ tone: "error", text: "通信が切れています。つながるまで待っています…" });
        }
        await new Promise((ok) => setTimeout(ok, POLL_MS));
      }
    };

    const onVisible = () => {
      if (document.visibilityState !== "visible") close();
      else if (!trackRef.current) void open();
    };
    document.addEventListener("visibilitychange", onVisible);
    onVisible();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      close();
    };
  }, []);

  const focusAt = async (e: PointerEvent<HTMLVideoElement>) => {
    const track = trackRef.current;
    if (!track || !canFocus) return;
    const box = e.currentTarget.getBoundingClientRect();
    const point = { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height };
    try {
      await track.applyConstraints(focusConstraints({ focusMode: "single-shot", pointsOfInterest: [point] }));
      setFocus(point);
    } catch {
      setStatus({ tone: "error", text: "ピントを合わせられませんでした。もう一度押してください。" });
    }
  };
  const autoFocus = async () => {
    await trackRef.current?.applyConstraints(focusConstraints({ focusMode: "continuous", pointsOfInterest: [] })).catch(() => {});
    setFocus(null);
  };

  const tone = { wait: "bg-stone-200 text-stone-900", ok: "bg-green-100 text-green-950", error: "bg-red-100 text-red-900" }[status.tone];
  return (
    <>
      <p role={status.tone === "error" ? "alert" : "status"} className={`rounded-md px-4 py-3 font-bold ${tone}`}>
        {status.text}
      </p>
      <div className="relative self-center">
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          aria-label="カメラの映像"
          onPointerDown={focusAt}
          className="max-h-[65vh] max-w-full rounded bg-stone-900"
        />
        {focus && (
          <span
            aria-hidden
            className="pointer-events-none absolute h-16 w-16 -translate-x-1/2 -translate-y-1/2 rounded border-2 border-yellow-300"
            style={{ left: `${focus.x * 100}%`, top: `${focus.y * 100}%` }}
          />
        )}
      </div>
      {canFocus && (
        <p className="flex flex-wrap items-center gap-3 text-sm text-stone-700">
          ピントが合わないときは、映像の中の書類を押してください。
          {focus && (
            <button type="button" onClick={autoFocus} className="h-9 rounded-md border border-stone-400 px-3">
              自動に戻す
            </button>
          )}
        </p>
      )}
      <p className="text-sm text-stone-600">このページを開いたまま、スマホを書類の真上に固定してください。PC と同じアカウントでログインしているスマホだけが使えます。</p>
    </>
  );
}
