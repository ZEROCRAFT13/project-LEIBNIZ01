import { rotatedSize, type Rotation } from "@/lib/doc-camera-calc";

// 書類カメラ（高画質）の、PC の側の受け渡しと、写真の向きを直す処理。ブラウザで使う

export type Photo = { blob: Blob; width: number; height: number };

const GIVE_UP_MS = 25_000;

async function reason(r: Response, fallback: string): Promise<Error> {
  const body = (await r.json().catch(() => null)) as { error?: string } | null;
  return new Error(body?.error ?? fallback);
}

/** スマホに合図を出し、写真が届くまで待つ。失敗したら、画面に出せる文の Error を投げる */
export async function takeWithPhone(rotation: Rotation, signal: AbortSignal): Promise<Photo> {
  const offline = () => new Error("通信できませんでした。もう一度撮ってください。");
  const call = (path: string, method: string) =>
    fetch(`/documents/camera/shots${path}`, { method, signal }).catch(() => {
      throw offline();
    });

  const asked = await call("", "POST");
  if (!asked.ok) throw await reason(asked, "スマホに合図を出せませんでした。");
  const { id } = (await asked.json()) as { id: string };

  const until = Date.now() + GIVE_UP_MS;
  while (Date.now() < until) {
    await new Promise((ok) => setTimeout(ok, 400));
    const r = await call(`/${id}`, "GET");
    if (r.status === 202) continue;
    if (!r.ok) throw await reason(r, "写真を受け取れませんでした。");
    const blob = await r.blob().catch(() => {
      throw offline();
    });
    // 受け取ったら、サーバーの一時の置き場から消す（消せなくても5分で消える）
    void fetch(`/documents/camera/shots/${id}`, { method: "DELETE" }).catch(() => {});
    const image = await createImageBitmap(blob); // 写真に付いている向きの情報は、ここで直る
    try {
      if (rotation === 0 && blob.type === "image/jpeg") return { blob, width: image.width, height: image.height };
      return await turnPhoto(image, image, rotation);
    } finally {
      image.close();
    }
  }
  throw new Error("スマホから写真が届きませんでした。スマホの画面を確かめて、もう一度撮ってください。");
}

/** 向きを直して JPEG にする */
export async function turnPhoto(source: CanvasImageSource, { width, height }: { width: number; height: number }, rotation: Rotation): Promise<Photo> {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, rotatedSize(width, height, rotation));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("写真を作れませんでした。");
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(source, -width / 2, -height / 2);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
  if (!blob) throw new Error("写真を作れませんでした。");
  return { blob, width: canvas.width, height: canvas.height };
}
