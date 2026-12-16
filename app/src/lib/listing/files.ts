import "server-only";
import { createHash } from "node:crypto";
import { query, withActor } from "@/lib/db";
import { loadFile, saveFile } from "@/lib/storage";

// 出品台帳の商品画像と素材（写真・ロゴ）。ファイルは書類と同じ置き場所（lib/storage.ts。中身のハッシュの名前で上書きしない）。
//   product  … Amazon に出す商品画像。/listing-images/<name> でログインなしで見られる
//   material … 画像を作るための写真・ロゴ。/listing/files/<name>（ログインした代表・管理者だけ）

export type ListingFileKind = "main" | "hero" | "cpu" | "gpu" | "spec" | "manual" | "photo" | "logo";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpg|png|webp)$/;
const GEN_NAME_RE = /^(main|hero|cpu|gpu|spec)_[A-Za-z0-9._-]{1,120}_[0-9a-z]{4}\.jpg$/;
const MAX = 20 * 1024 * 1024;

/** 中身から画像の種類を決める（拡張子や送られた種類は信じない） */
export function sniffImage(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;

/**
 * 画像を保存する。
 *   素材：名前は中身から決める（m-ハッシュ.拡張子。同じ写真は1つ）
 *   作った商品画像：名前は「種類_対象_要約.jpg」（中身が変われば名前も変わる）
 *   手で作った商品画像：名前は台帳の割り当てで使っている名前（同じ名前は置き換える）
 */
export async function saveListingFile(
  userId: number,
  f: { purpose: "product" | "material"; kind: ListingFileKind; name?: string; label?: string; bytes: Uint8Array },
): Promise<{ ok: true; name: string } | { ok: false; message: string }> {
  if (f.bytes.length === 0 || f.bytes.length > MAX) return { ok: false, message: "画像は20MBまでです。" };
  const type = sniffImage(f.bytes);
  if (!type) return { ok: false, message: "JPEG・PNG・WebP の画像を選んでください。" };
  const sha = createHash("sha256").update(f.bytes).digest("hex");
  let name: string;
  if (f.purpose === "material") name = `m-${sha.slice(0, 16)}.${EXT[type]}`;
  else {
    name = String(f.name ?? "");
    if (!NAME_RE.test(name)) return { ok: false, message: "画像の名前は英数字と . _ - で、拡張子は jpg・png・webp にしてください。" };
    if (f.kind !== "manual" && (!GEN_NAME_RE.test(name) || !name.startsWith(`${f.kind}_`) || type !== "image/jpeg")) return { ok: false, message: "作った画像の名前が正しくありません。" };
    if (!name.toLowerCase().endsWith(`.${EXT[type]}`)) return { ok: false, message: "拡張子と画像の種類が合っていません。" };
  }
  const uri = await saveFile(f.bytes, sha, EXT[type]);
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(
      `INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, label, kind, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (name) DO UPDATE SET storage_uri = EXCLUDED.storage_uri, content_type = EXCLUDED.content_type, bytes = EXCLUDED.bytes,
         sha256 = EXCLUDED.sha256, uploaded_by = EXCLUDED.uploaded_by, uploaded_at = now()
       WHERE core.listing_files.sha256 <> EXCLUDED.sha256 AND core.listing_files.purpose = EXCLUDED.purpose`,
      [name, f.purpose, uri, type, f.bytes.length, sha, String(f.label ?? "").slice(0, 200), f.kind, userId],
    );
  });
  return { ok: true, name };
}

export async function readListingFile(name: string, purpose?: "product"): Promise<{ bytes: Buffer; type: string } | null> {
  if (!NAME_RE.test(name)) return null;
  const [r] = await query<{ storage_uri: string; content_type: string }>(
    `SELECT storage_uri, content_type FROM core.listing_files WHERE name = $1 AND ($2::text IS NULL OR purpose = $2)`,
    [name, purpose ?? null],
  );
  if (!r) return null;
  return { bytes: await loadFile(r.storage_uri), type: r.content_type };
}

export type MaterialRow = { name: string; label: string; kind: string | null; bytes: number; uploadedAt: Date };

export async function listMaterials(): Promise<MaterialRow[]> {
  return query<MaterialRow>(
    `SELECT name, label, kind, bytes, uploaded_at AS "uploadedAt" FROM core.listing_files WHERE purpose = 'material' ORDER BY uploaded_at DESC LIMIT 500`,
  );
}

/** ある商品画像の名前のうち、もう保存してあるもの */
export async function existingProducts(names: string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const rows = await query<{ name: string }>(`SELECT name FROM core.listing_files WHERE purpose = 'product' AND name = ANY($1::text[])`, [names]);
  return new Set(rows.map((r) => r.name));
}

/** Amazon に書く商品画像の URL */
export function publicImageUrl(name: string): string {
  const base = (process.env.ZB_PUBLIC_URL || process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  return `${base}/listing-images/${encodeURIComponent(name)}`;
}
