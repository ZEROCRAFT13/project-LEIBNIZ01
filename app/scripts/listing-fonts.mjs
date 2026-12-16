// 出品台帳の商品画像に使うフォント（Noto Sans JP・Bai Jamjuree）を public/listing-fonts に置く（npm run dev・build の前に動く）。
//   @fontsource の CSS から「部分のファイル → 文字の範囲」を読み、画像に出てくる文字が入っている部分だけを画面が読み込めるようにする。
//   manifest.json … { 書体名: { weights: [太さ], subsets: [{ id, range }] } }。ファイルは <書体>/<id>-<太さ>.woff2
//   どちらも SIL Open Font License（@fontsource の LICENSE を一緒に置く）
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(app, "public", "listing-fonts");
const FONTS = [
  { family: "Noto Sans JP", pkg: "noto-sans-jp", weights: [400, 500, 700] },
  { family: "Bai Jamjuree", pkg: "bai-jamjuree", weights: [400, 500, 600, 700] },
];

const manifest = {};
for (const f of FONTS) {
  const dir = join(app, "node_modules", "@fontsource", f.pkg);
  await mkdir(join(out, f.pkg), { recursive: true });
  const subsets = new Map();
  for (const w of f.weights) {
    const css = await readFile(join(dir, `${w}.css`), "utf8");
    for (const block of css.split("@font-face").slice(1)) {
      const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(block)?.[1];
      const range = /unicode-range:\s*([^;]+);/.exec(block)?.[1]?.trim();
      if (!file || !range || /italic/.test(file)) continue;
      const id = file.replace(`${f.pkg}-`, "").replace(`-${w}-normal.woff2`, "");
      if (!subsets.has(id)) subsets.set(id, range);
      await copyFile(join(dir, "files", file), join(out, f.pkg, `${id}-${w}.woff2`));
    }
  }
  await copyFile(join(dir, "LICENSE"), join(out, f.pkg, "LICENSE")).catch(() => {});
  manifest[f.family] = { key: f.pkg, weights: f.weights, subsets: [...subsets].map(([id, range]) => ({ id, range })) };
}
await writeFile(join(out, "manifest.json"), JSON.stringify(manifest));
console.log(`listing-fonts: ${Object.entries(manifest).map(([k, v]) => `${k} ${v.subsets.length}`).join("、")}`);
