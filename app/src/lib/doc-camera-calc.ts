import type { DocumentKind } from "@/lib/document-calc";
import { documentKindLabel, label } from "@/lib/labels";

// 書類カメラ（PC につないだスマホを、上から撮るカメラにする）で使う判定。ブラウザの機能を使わないので、そのままテストできる。

/** 書類カメラで選べる種類。よく撮る順 */
export const CAMERA_KINDS = ["receipt", "delivery_note", "warranty_card", "invoice", "photo"] as const satisfies readonly DocumentKind[];
export type CameraKind = (typeof CAMERA_KINDS)[number];

export type Camera = { id: string; label: string };
export type Rotation = 0 | 90 | 180 | 270;

/** 前に選んだカメラ → スマホらしい名前のカメラ → 最初のカメラ、の順。前に選んだカメラが外れていて、スマホもないときは、顔を写すカメラなどに黙って替えずに null */
export function pickCamera(cameras: Camera[], savedId: string | null): Camera | null {
  return (
    cameras.find((c) => c.id === savedId) ??
    cameras.find((c) => /android|pixel/i.test(c.label)) ??
    (savedId ? null : (cameras[0] ?? null))
  );
}

/** 取り込むファイルの名前。種類の名前を入れておくと、取り込みの側がその種類で登録する（document-calc の guessKind） */
export function shotFileName(kind: CameraKind, takenAt: Date): string {
  const at = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Tokyo" }).format(takenAt);
  return `${label(documentKindLabel, kind)} ${at.replaceAll(":", "")}.jpg`;
}

/** 向きを直したあとの幅と高さ */
export function rotatedSize(width: number, height: number, rotation: Rotation): { width: number; height: number } {
  return rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

/** A4 を 200dpi で写せる画素数（2,338×1,654）があるか。国税庁の一問一答（スキャナ保存）の目安 */
export function enoughForA4(width: number, height: number): boolean {
  return Math.max(width, height) >= 2338 && Math.min(width, height) >= 1654;
}
