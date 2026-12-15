// 個人情報の区画（pii）を読み書きしているのが lib/pii/ の中だけか、コードを読んで確かめる（CLAUDE.md ルール2）。
//   ・pii スキーマを SQL で触る（「pii.」）のは lib/pii/ の中だけ
//   ・個人情報の窓口の接続（lib/pii/db）を読み込むのも lib/pii/ の中だけ（画面やほかの処理は lib/pii/ の関数を通す）
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "node_modules" ? [] : files(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe("個人情報の区画の境目", () => {
  const all = files(SRC).map((p) => ({ rel: relative(SRC, p).split(sep).join("/"), text: readFileSync(p, "utf8") }));
  const outside = all.filter((f) => !f.rel.startsWith("lib/pii/"));

  it("lib/pii/ の外のコードは、pii スキーマを SQL で触らない", () => {
    const bad = outside.filter((f) => /\bpii\.[a-z_]+/.test(f.text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""))).map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it("lib/pii/ の外のコードは、個人情報の窓口の接続（lib/pii/db）を読み込まない", () => {
    const bad = outside.filter((f) => /from\s+["']@\/lib\/pii\/db["']/.test(f.text)).map((f) => f.rel);
    expect(bad).toEqual([]);
  });

  it("このテストが本当にファイルを読んでいる", () => {
    expect(all.some((f) => f.rel === "lib/pii/db.ts")).toBe(true);
    expect(all.length).toBeGreaterThan(100);
  });
});
