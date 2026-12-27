"use server";

import { requirePurchaser } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import { previewImport, registerImport, type Input, type View } from "@/lib/import-docs/register";

// 輸入の書類の読み取りと登録。ファイルは保存せず、毎回ここで読み直す。
export type UploadState = { ok: boolean; message: string; view: View | null; at: number } | null;

const MAX_FILES = 10;
const MAX_TOTAL = 20 * 1024 * 1024;

/** 画面で選んだこと。形がちがうものは捨てる（中身は register.ts が書類・DB と照らして確かめる） */
function parseInput(raw: FormDataEntryValue | null): Input {
  let v: unknown;
  try {
    v = JSON.parse(String(raw ?? "{}"));
  } catch {
    return {};
  }
  const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
  const strings = (x: unknown) => Object.fromEntries(Object.entries(obj(x)).filter((e): e is [string, string] => typeof e[1] === "string"));
  const o = obj(v);
  return {
    supplierId: typeof o.supplierId === "number" ? o.supplierId : null,
    rows: strings(o.rows),
    expenses: strings(o.expenses),
    items: Object.fromEntries(
      Object.entries(obj(o.items)).map(([k, x]) => {
        const i = obj(x);
        return [k, { partModelId: typeof i.partModelId === "number" ? i.partModelId : null, name: String(i.name ?? ""), category: String(i.category ?? ""), volumeL: String(i.volumeL ?? "") }];
      }),
    ),
    deposits: Object.fromEntries(Object.entries(obj(o.deposits)).map(([k, x]) => [k, { use: obj(x).use === true, on: String(obj(x).on ?? "") }])),
    checked: o.checked === true,
    seenTotal: typeof o.seenTotal === "number" ? o.seenTotal : null,
  };
}

export async function uploadImportAction(_prev: UploadState, formData: FormData): Promise<UploadState> {
  const viewer = await requirePurchaser("/imports/upload");
  const files = formData.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  const fail = (message: string) => ({ ok: false, message, view: null, at: Date.now() });
  if (files.length === 0) return fail("書類のファイルを選んでください。");
  if (files.length > MAX_FILES) return fail(`一度に入れられるのは${MAX_FILES}ファイルまでです。`);
  if (files.reduce((a, f) => a + f.size, 0) > MAX_TOTAL) return fail("ファイルの合計が大きすぎます（20MBまで）。便ごとに分けて入れてください。");
  const read = await Promise.all(files.map(async (f) => ({ name: f.name.slice(0, 200), bytes: new Uint8Array(await f.arrayBuffer()) })));
  const input = parseInput(formData.get("input"));
  if (formData.get("op") === "register") return { ...(await registerImport(viewer.user.id, read, input, todayJst())), at: Date.now() };
  return { ok: true, message: "", view: await previewImport(read, input, todayJst()), at: Date.now() };
}
