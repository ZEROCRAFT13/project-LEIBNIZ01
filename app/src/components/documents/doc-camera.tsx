"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { uploadDocumentAction, type UploadResult } from "@/app/documents/actions";
import { beep } from "@/components/beep";
import {
  CAMERA_KINDS,
  enoughForA4,
  pickCamera,
  rotatedSize,
  shotFileName,
  type Camera,
  type CameraKind,
  type Rotation,
} from "@/lib/doc-camera-calc";
import { documentKindLabel, label } from "@/lib/labels";
import { PhoneGuide } from "./phone-guide";
import { takeWithPhone, turnPhoto } from "./phone-shot";

// 書類カメラ。スマホで撮った写真を、今開いている仕入れにつける。撮り方は2つ。
//   ・高画質：スマホで撮影用のページ（/documents/camera）を開いておき、合図を出して写真を送ってもらう
//   ・USB：USB でつないだスマホ（Android の「ウェブカメラ」）の映像を出し、その1コマを撮る。画質は 1080p ほど
//   ・取り込んだ書類は消せないので、撮ったあとに見て確かめてから保存する
//   ・ボタンを押しても、シリアルの欄からカーソルを動かさない（続けて読み取り機で読めるように）

type Mode = "phone" | "usb";
type Settings = { on: boolean; mode: Mode; cameraId: string | null; rotation: Rotation };
type Shot = { blob: Blob; url: string; takenAt: Date; width: number; height: number };
type Live = { state: "starting" } | { state: "ready"; width: number; height: number } | { state: "error"; message: string };

// 使うかどうか・カメラ・向きは、この PC に覚えておく（次の仕入れを開いても、そのまま撮れる）
const KEY = "zb-doc-camera";
const listeners = new Set<() => void>();
let unsaved: string | null = null; // 保存できないブラウザでは、画面を開いている間だけ覚える
const readSettings = () => {
  try {
    return localStorage.getItem(KEY) ?? unsaved;
  } catch {
    return unsaved;
  }
};
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
function parseSettings(raw: string | null): Settings {
  try {
    const s = JSON.parse(raw ?? "{}") as Partial<Settings> | null;
    return {
      on: s?.on === true,
      mode: s?.mode === "usb" ? "usb" : "phone",
      cameraId: typeof s?.cameraId === "string" ? s.cameraId : null,
      rotation: ([0, 90, 180, 270] as const).find((r) => r === s?.rotation) ?? 0,
    };
  } catch {
    return { on: false, mode: "phone", cameraId: null, rotation: 0 };
  }
}

const stopStream = (stream: MediaStream) => stream.getTracks().forEach((t) => t.stop());

async function listCameras(): Promise<Camera[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === "videoinput").map((d) => ({ id: d.deviceId, label: d.label }));
}

function cameraError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "カメラが許可されていません。アドレス欄の左の印から、カメラを「許可」にしてください。";
  if (name === "NotReadableError") return "ほかのアプリがカメラを使っています。Zoom などを閉じてください。";
  return "カメラが見つかりません。スマホを USB でつなぎ、USB の接続用途を「ウェブカメラ」にしてください。";
}

export function DocCamera({ purchaseId, supplier }: { purchaseId: number; supplier: string }) {
  const raw = useSyncExternalStore(subscribe, readSettings, () => null);
  const settings = parseSettings(raw);
  const save = (next: Partial<Settings>) => {
    unsaved = JSON.stringify({ ...settings, ...next });
    try {
      localStorage.setItem(KEY, unsaved);
    } catch {
      // 覚えられなくても、今の画面では使える
    }
    listeners.forEach((f) => f());
  };

  // スマホで開いたときは出さない（スマホは、書類の欄からその場で撮れる）
  return (
    <aside aria-label="書類カメラ" className="fixed bottom-4 right-4 z-30 hidden md:block">
      {settings.on ? (
        <CameraPanel purchaseId={purchaseId} supplier={supplier} settings={settings} save={save} />
      ) : (
        <button type="button" onClick={() => save({ on: true })} className="h-12 rounded-md bg-stone-900 px-5 font-bold text-white shadow-lg">
          書類カメラを使う
        </button>
      )}
    </aside>
  );
}

function CameraPanel({
  purchaseId,
  supplier,
  settings: { mode, cameraId, rotation },
  save,
}: {
  purchaseId: number;
  supplier: string;
  settings: Settings;
  save: (next: Partial<Settings>) => void;
}) {
  const [live, setLive] = useState<Live>({ state: "starting" });
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [usingId, setUsingId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [kind, setKind] = useState<CameraKind>("receipt");
  const [shot, setShot] = useState<Shot | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const askRef = useRef<AbortController | null>(null);
  const usb = mode === "usb";

  // カメラを開く。画面を離れたら必ず止める（スマホの電池と熱のため）
  useEffect(() => {
    if (!usb) return;
    let closed = false;
    let stream: MediaStream | null = null;
    const fail = (message: string) => {
      if (stream) stopStream(stream);
      stream = null;
      if (!closed) setLive({ state: "error", message });
    };
    const open = async () => {
      let found = await listCameras();
      if (found.length > 0 && found.every((c) => !c.label)) {
        // 許可をもらうまでは名前が見えない
        stopStream(await navigator.mediaDevices.getUserMedia({ video: true }));
        found = await listCameras();
      }
      if (closed) return;
      setCameras(found);
      const camera = pickCamera(found, cameraId);
      if (!camera) return fail(cameraError(null));
      const opened = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: { exact: camera.id }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      });
      const video = videoRef.current;
      if (closed || !video) return stopStream(opened);
      stream = opened;
      opened.getVideoTracks()[0].addEventListener("ended", () => fail("カメラとの接続が切れました。ケーブルとスマホの「ウェブカメラ」を確かめてください。"));
      video.srcObject = opened;
      await video.play();
      if (closed || !stream) return;
      setUsingId(camera.id);
      setLive({ state: "ready", width: video.videoWidth, height: video.videoHeight });
    };
    // つなぎ直したら、自動で開き直す
    const onChange = () => {
      if (!stream) setAttempt((n) => n + 1);
    };
    const devices = navigator.mediaDevices as MediaDevices | undefined;
    devices?.addEventListener("devicechange", onChange);
    open().catch((error) => fail(cameraError(error)));
    return () => {
      closed = true;
      devices?.removeEventListener("devicechange", onChange);
      if (stream) stopStream(stream);
    };
  }, [usb, cameraId, attempt]);

  // 閉じたら、スマホの写真を待つのをやめる
  useEffect(() => () => askRef.current?.abort(), []);

  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot]);

  const show = (photo: { blob: Blob; width: number; height: number }, takenAt: Date) => {
    setResult(null);
    setShot({ ...photo, url: URL.createObjectURL(photo.blob), takenAt });
  };

  const takeUsb = async () => {
    const video = videoRef.current;
    if (live.state !== "ready" || !video?.videoWidth) return;
    const takenAt = new Date();
    show(await turnPhoto(video, { width: video.videoWidth, height: video.videoHeight }, rotation), takenAt);
  };

  const takePhone = async () => {
    if (asking) return;
    const abort = new AbortController();
    askRef.current = abort;
    setAsking(true);
    setPhoneError(null);
    const takenAt = new Date();
    try {
      const photo = await takeWithPhone(rotation, abort.signal);
      if (!abort.signal.aborted) show(photo, takenAt);
    } catch (error) {
      if (abort.signal.aborted) return;
      setPhoneError(error instanceof Error ? error.message : "撮れませんでした。");
      beep(false);
    } finally {
      setAsking(false);
    }
  };

  const store = async () => {
    if (!shot || saving) return;
    setSaving(true);
    const name = shotFileName(kind, shot.takenAt);
    const fd = new FormData();
    fd.set("file", new File([shot.blob], name, { type: "image/jpeg" }));
    fd.set("purchaseId", String(purchaseId));
    let r: UploadResult;
    try {
      r = await uploadDocumentAction(fd);
    } catch {
      r = { status: "rejected", name, reason: "送れませんでした。もう一度「保存」を押してください。" };
    }
    beep(r.status !== "rejected");
    setResult(r);
    if (r.status !== "rejected") setShot(null); // 送れなかったときは、撮った写真を残す
    setSaving(false);
  };

  // F9：撮る → もう一度押すと保存。日本語の変換中の F9（英数にする）は取らない
  const main = shot ? store : usb ? takeUsb : takePhone;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F9" || e.repeat || e.isComposing) return;
      e.preventDefault();
      void main();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const keepFocus = (e: MouseEvent) => e.preventDefault();
  const ready = usb && live.state === "ready";
  const size = usb && live.state === "ready" ? live : { width: 16, height: 9 };
  const out = shot ?? rotatedSize(size.width, size.height, rotation);
  const quality = shot ?? (ready ? size : null);
  const small = "h-9 rounded-md border border-stone-400 px-3 text-sm";

  return (
    <section className={`flex max-h-[calc(100vh-2rem)] flex-col gap-3 overflow-y-auto rounded-lg border border-stone-400 bg-white p-4 shadow-xl ${
        shot ? "w-[min(72rem,calc(100vw-2rem))]" : "w-[26rem]" // 撮ったあとは、字を確かめられるように大きく出す
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-bold">
          書類カメラ
          <span className="block text-sm font-medium text-stone-700">
            {supplier}（仕入れ #{purchaseId}）につけます
          </span>
        </h2>
        <button type="button" onClick={() => save({ on: false })} className={small}>
          閉じる
        </button>
      </div>

      <div role="group" aria-label="撮り方" className="flex gap-1">
        {(["phone", "usb"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            disabled={shot !== null || asking}
            onMouseDown={keepFocus}
            onClick={() => {
              setLive({ state: "starting" });
              save({ mode: m });
            }}
            className={`h-9 flex-1 rounded-md border px-3 text-sm disabled:opacity-60 ${mode === m ? "border-blue-700 bg-blue-50 font-bold text-blue-900" : "border-stone-300"}`}
          >
            {m === "phone" ? "高画質（スマホのページ）" : "USB の映像"}
          </button>
        ))}
      </div>

      {!usb && !shot && <PhoneGuide />}
      {!usb && phoneError && (
        <p role="alert" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
          {phoneError}
        </p>
      )}

      <div
        className={`relative mx-auto overflow-hidden rounded bg-stone-900 ${usb || shot ? "" : "hidden"}`}
        style={{ width: `min(100%, ${((shot ? 62 : 50) * out.width) / out.height}vh)`, aspectRatio: `${out.width} / ${out.height}` }}
      >
        <video
          ref={videoRef}
          muted
          playsInline
          aria-label="カメラの映像"
          className="absolute left-1/2 top-1/2 max-w-none"
          style={{ width: `${(100 * size.width) / rotatedSize(size.width, size.height, rotation).width}%`, transform: `translate(-50%, -50%) rotate(${rotation}deg)` }}
        />
        {shot && (
          // eslint-disable-next-line @next/next/no-img-element -- 撮ったばかりで、まだ送っていない写真
          <img src={shot.url} alt="撮った写真" className="absolute inset-0 h-full w-full object-contain" />
        )}
        {usb && live.state === "starting" && <p className="absolute inset-0 grid place-items-center text-sm text-white">カメラを開いています…</p>}
      </div>

      {usb && live.state === "error" && (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
          {live.message}
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="font-bold underline">
            もう一度つなぐ
          </button>
        </div>
      )}

      <div role="group" aria-label="書類の種類" className="flex flex-wrap gap-1">
        {CAMERA_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onMouseDown={keepFocus}
            onClick={() => setKind(k)}
            className={`h-9 rounded-md border px-3 text-sm ${kind === k ? "border-blue-700 bg-blue-50 font-bold text-blue-900" : "border-stone-300"}`}
          >
            {label(documentKindLabel, k)}
          </button>
        ))}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={main}
          disabled={saving || asking || (!shot && usb && !ready)}
          className="h-12 flex-1 rounded-md bg-blue-800 font-bold text-white disabled:opacity-60"
        >
          {saving ? "保存しています…" : asking ? "スマホで撮っています…" : shot ? "保存（F9）" : "撮る（F9）"}
        </button>
        {shot && (
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => setShot(null)}
            disabled={saving}
            className="h-12 rounded-md border border-stone-400 px-4 font-bold disabled:opacity-60"
          >
            撮り直す
          </button>
        )}
      </div>
      {shot && <p className="text-xs text-stone-600">字が読めるか確かめてください。保存した書類は消せません。</p>}

      {result && (
        <p
          role={result.status === "rejected" ? "alert" : "status"}
          className={`rounded-md px-3 py-2 text-sm ${result.status === "rejected" ? "bg-red-100 text-red-900" : "bg-green-100 text-green-950"}`}
        >
          {result.status === "rejected" ? (
            `✗ ${result.reason}`
          ) : (
            <>
              ✓ {result.name} を保存しました{" "}
              <Link href={`/documents/${result.id}`} className="font-bold underline">
                開く
              </Link>
            </>
          )}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {usb && cameras.length > 0 && (
          <select
            aria-label="カメラ"
            value={ready ? usingId : ""}
            onChange={(e) => {
              setLive({ state: "starting" });
              save({ cameraId: e.target.value });
            }}
            className="h-9 min-w-0 flex-1 rounded-md border border-stone-400 bg-white px-2"
          >
            {!ready && <option value="">カメラを選ぶ</option>}
            {cameras.map((c, i) => (
              <option key={c.id} value={c.id}>
                {c.label || `カメラ ${i + 1}`}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          onMouseDown={keepFocus}
          onClick={() => save({ rotation: ((rotation + 90) % 360) as Rotation })}
          disabled={shot !== null || asking}
          className={`${small} disabled:opacity-60`}
        >
          向きを回す{!usb && rotation > 0 && `（${rotation}°）`}
        </button>
      </div>
      {quality && (
        <p className="text-xs text-stone-600">
          画質 {quality.width}×{quality.height}。
          {!enoughForA4(quality.width, quality.height) && "A4 を写すと 200dpi に届きません。紙は捨てずに残してください。"}
        </p>
      )}
      {usb && (
      <details className="text-sm">
        <summary className="cursor-pointer text-blue-800">スマホのつなぎ方（Pixel）</summary>
        <ol className="mt-1 list-decimal pl-5 text-stone-700">
          <li>データ通信のできる USB ケーブルで、PC につなぐ</li>
          <li>スマホの通知「このデバイスを USB で充電中」を押し、「USB の接続用途」で「ウェブカメラ」を選ぶ</li>
          <li>通知の「ウェブカメラ」を開き、背面のカメラと、書類が画面いっぱいになる大きさを選ぶ。「HQ」があれば入れる</li>
        </ol>
      </details>
      )}
    </section>
  );
}
