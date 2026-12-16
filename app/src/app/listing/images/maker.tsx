"use client";

import { useRouter } from "next/navigation";
import { startTransition, useActionState, useState } from "react";
import { setGenDefaultsAction, setLogoAction, setPartPhotoAction, uploadGeneratedAction, uploadManualAction, uploadMaterialAction, type SimpleState } from "../actions";
import { cutUrl } from "./cut";
import { IMG } from "./imggen";

// 商品画像を画面で描いて保存する（1枚ずつ順番に）。写真・ロゴは同じ場所（/listing/files/）から読むので、canvas に書き出せる

type Item = { kind: string; slot: string; name: string; who: string; data: Record<string, unknown>; warn: string[]; label: string; skus: string[]; exists: boolean };

const fileUrl = (ref: unknown) => (!ref || String(ref).startsWith("builtin:") ? "" : `/listing/files/${encodeURIComponent(String(ref))}`);
const logoUrl = (ref: unknown, dflt: string) => (ref === "none" ? "" : !ref ? dflt : fileUrl(ref));

// defaultLogo ＝ 同梱のロゴ（Zero-Craft）を既定にするか（ブランドの設定 ZB_BRAND_LOGO）
async function draw(item: Item, defaultLogo: boolean): Promise<{ blob: Blob; over: string[] }> {
  const d: Record<string, unknown> = { ...item.data };
  if (item.kind === "main" || item.kind === "hero") d.product = fileUrl(d.product);
  if (item.kind === "hero" && d.cut && d.product) d.product = await cutUrl(String(d.product));
  if (item.kind === "cpu" || item.kind === "gpu") {
    d.photo = fileUrl(d.photo);
    d.logoDark = logoUrl(d.logoDark, defaultLogo ? "/listing-assets/logo-ondark.png" : "");
  }
  if (item.kind === "hero") d.logo = logoUrl(d.logo, defaultLogo ? "/listing-assets/logo-onlight.png" : "");
  const r = await IMG.render(item.kind, d);
  try {
    return { blob: await IMG.toBlob(r.canvas, "image/jpeg", 0.93), over: r.over };
  } catch (e) {
    throw new Error((e as Error)?.name === "SecurityError" ? "このブラウザでは画像に書き出せません。Chrome か Edge で開いてください" : String((e as Error)?.message ?? e));
  }
}

export function ImageMaker({ items, defaultLogo }: { items: Item[]; defaultLogo: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Record<string, { url: string; over: string[] }>>({});
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState("");
  const todo = items.filter((i) => !i.exists && !done[i.name]);
  const run = async (list: Item[]) => {
    setBusy(true);
    let n = 0;
    for (const it of list) {
      n += 1;
      setProgress(`${n} / ${list.length}：${it.label}（${it.who}）`);
      try {
        const { blob, over } = await draw(it, defaultLogo);
        const fd = new FormData();
        fd.set("name", it.name);
        fd.set("kind", it.kind);
        fd.set("file", new File([blob], it.name, { type: "image/jpeg" }));
        const r = await uploadGeneratedAction(fd);
        if (!r.ok) throw new Error(r.message);
        setDone((cur) => ({ ...cur, [it.name]: { url: URL.createObjectURL(blob), over } }));
      } catch (e) {
        setErrs((cur) => ({ ...cur, [it.name]: String((e as Error)?.message ?? e) }));
      }
    }
    setProgress("");
    setBusy(false);
    startTransition(() => router.refresh());
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy || todo.length === 0}
          onClick={() => run(todo)}
          className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60"
        >
          {busy ? "作っています…" : `まだない画像を作る（${todo.length}枚）`}
        </button>
        {progress && <span className="text-sm text-stone-600">{progress}</span>}
      </div>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((it) => {
          const local = done[it.name];
          const src = local?.url ?? (it.exists ? `/listing-images/${encodeURIComponent(it.name)}` : "");
          return (
            <li key={it.name} className="flex flex-col gap-1 text-xs">
              <div className="relative aspect-square overflow-hidden rounded-md border border-stone-300 bg-stone-100">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {src ? <img src={src} alt={`${it.label}の画像`} className="h-full w-full object-contain" /> : <span className="absolute inset-0 grid place-items-center text-stone-500">まだ作っていない</span>}
                <span className="absolute left-1 top-1 rounded bg-stone-900/80 px-1.5 py-0.5 text-[10px] text-white">{it.slot}</span>
              </div>
              <span className="font-medium">{it.label}</span>
              <span className="truncate text-stone-500" title={it.who}>
                {it.who}（{it.skus.length}構成）
              </span>
              {[...it.warn, ...(local?.over ?? [])].map((w) => (
                <span key={w} className="text-[#7a2e05]">
                  {w}
                </span>
              ))}
              {errs[it.name] && (
                <span className="text-[#8a1c12]">
                  作れませんでした：{errs[it.name]}{" "}
                  <button type="button" className="underline" disabled={busy} onClick={() => run([it])}>
                    やり直す
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 手で作った商品画像を上げる（ファイル名を割り当ての名前にそろえておく） */
export function ManualUpload({ names }: { names: string[] }) {
  const router = useRouter();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <input
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        disabled={busy}
        aria-label="手で作った商品画像"
        className="text-sm"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (!files.length) return;
          setBusy(true);
          const want = new Set(names);
          const ok: string[] = [];
          const bad: string[] = [];
          for (const f of files) {
            if (!want.has(f.name)) {
              bad.push(`${f.name}（割り当てにない名前）`);
              continue;
            }
            const fd = new FormData();
            fd.set("file", f);
            const r = await uploadManualAction(fd);
            if (r.ok) ok.push(f.name);
            else bad.push(`${f.name}：${r.message}`);
          }
          setMsg(`${ok.length} 枚を上げました。${bad.length ? `上げなかったもの：${bad.join("／")}` : ""}`);
          setBusy(false);
          startTransition(() => router.refresh());
        }}
      />
      {msg && <span className="text-sm text-stone-700">{msg}</span>}
    </div>
  );
}

function Msg({ s }: { s: SimpleState }) {
  if (!s) return null;
  return (
    <span role={s.ok ? "status" : "alert"} className={`text-sm ${s.ok ? "text-green-900" : "text-[#8a1c12]"}`}>
      {s.message}
    </span>
  );
}

export function GenDefaultsButton({ seriesId }: { seriesId: number }) {
  const [s, act, pending] = useActionState(setGenDefaultsAction, null);
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          const fd = new FormData();
          fd.set("seriesId", String(seriesId));
          startTransition(() => act(fd));
        }}
        className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60"
      >
        画像の設定を初期値で作る
      </button>
      <Msg s={s} />
    </div>
  );
}

export function MaterialUpload() {
  const [s, act, pending] = useActionState(uploadMaterialAction, null);
  const [kind, setKind] = useState("photo");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.querySelector<HTMLInputElement>("input[type=file]");
        const fd = new FormData();
        for (const f of input?.files ?? []) fd.append("file", f);
        fd.set("kind", kind);
        startTransition(() => act(fd));
      }}
      className="flex flex-wrap items-center gap-3"
    >
      <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="素材の種類" className="rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm">
        <option value="photo">写真（ケース・CPU・グラボ）</option>
        <option value="logo">ロゴ</option>
      </select>
      <input type="file" multiple accept="image/jpeg,image/png,image/webp" aria-label="素材の画像" className="text-sm" />
      <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center rounded-md border border-blue-800 bg-blue-800 px-4 text-sm font-medium text-white disabled:opacity-60">
        {pending ? "上げています…" : "素材に上げる"}
      </button>
      <Msg s={s} />
    </form>
  );
}

export function MaterialSelect({
  mode,
  id,
  current,
  options,
  defaultLogo = true,
}: {
  mode: { type: "part" } | { type: "logo"; which: "light" | "dark" };
  id?: number;
  current: string;
  options: { name: string; label: string }[];
  defaultLogo?: boolean;
}) {
  const [s, act, pending] = useActionState(mode.type === "part" ? setPartPhotoAction : setLogoAction, null);
  const [v, setV] = useState(current);
  return (
    <div className="flex flex-wrap items-center gap-3">
      {v && v !== "none" && !v.startsWith("builtin:") && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/listing/files/${encodeURIComponent(v)}`} alt="" className="h-14 w-14 rounded border border-stone-300 bg-white object-contain" />
      )}
      <select
        value={v}
        disabled={pending}
        aria-label={mode.type === "part" ? "写真" : "ロゴ"}
        onChange={(e) => {
          setV(e.target.value);
          const fd = new FormData();
          if (mode.type === "part") {
            fd.set("partId", String(id));
            fd.set("photo", e.target.value);
          } else {
            fd.set("which", mode.which);
            fd.set("ref", e.target.value);
          }
          startTransition(() => act(fd));
        }}
        className="max-w-80 rounded-md border border-[#cfcfc8] bg-white px-2 py-1.5 text-sm"
      >
        <option value="">{mode.type === "part" ? "（写真なし）" : defaultLogo ? "既定のロゴ（Zero-Craft）" : "ロゴを入れない（既定）"}</option>
        {mode.type === "logo" && (defaultLogo || v === "none") && <option value="none">ロゴを入れない</option>}
        {v && v !== "none" && !options.some((o) => o.name === v) && <option value={v}>（台帳の写真：選び直してください）</option>}
        {options.map((o) => (
          <option key={o.name} value={o.name}>
            {o.label || o.name}
          </option>
        ))}
      </select>
      <Msg s={s} />
    </div>
  );
}
