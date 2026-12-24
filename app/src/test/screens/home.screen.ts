// ホームを開けることと、画面のテストの土台（start.ts）が、壊れた画面と外への接続を本当に見つけることを確かめる
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool } from "@/lib/db";
import { startScreens, type Screens } from "./start";

let screens: Screens;

beforeAll(async () => {
  screens = await startScreens();
});

afterAll(async () => {
  await getPool().end();
  await screens?.stop();
});

describe("ホーム", () => {
  it("代表には「今日やること」が出る", async () => {
    expect(await screens.open(screens.owner, "/")).toEqual({
      at: "/",
      headings: [expect.stringMatching(/^今日やること \d+件$/)],
      overflow: 0,
      problems: [],
    });
  });

  it("組立担当は開けず、組立の画面に回る", async () => {
    expect(await screens.open(screens.assembler, "/")).toEqual({ at: "/assembly", headings: ["組立"], overflow: 0, problems: [] });
  });
});

describe("テストの土台", () => {
  it("DB の列がなくて壊れた画面を、エラーとして見つける", async () => {
    // zb_app は表の形を変えられないので、管理者で写しの DB につなぐ
    const url = new URL(process.env.ZB_TEST_ADMIN_URL!);
    url.pathname = new URL(process.env.DATABASE_URL!).pathname;
    const admin = new Client({ connectionString: url.href });
    await admin.connect();
    try {
      await admin.query("ALTER TABLE core.part_models RENAME COLUMN jan_code TO jan_code_moved");
      const { problems } = await screens.open(screens.owner, "/settings/parts");
      expect(problems.join("\n")).toContain("jan_code does not exist");
    } finally {
      await admin.query("ALTER TABLE core.part_models RENAME COLUMN jan_code_moved TO jan_code");
      await admin.end();
    }
    expect((await screens.open(screens.owner, "/settings/parts")).problems).toEqual([]);
  });

  it("アプリから外への接続は、つながる前に止まる", () => {
    const guard = pathToFileURL(resolve("src/test/screens/app-guard.mjs")).href;
    const code = `fetch("https://example.com").then(() => console.log("つながった"), (e) => console.log(e.cause?.message ?? e.message))`;
    const r = spawnSync(process.execPath, ["--import", guard, "-e", code], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe("画面のテストでは、外に接続しません: example.com");
    expect(r.stderr).toContain("外への接続を止めました: example.com");
  });

  it("Chrome から外への接続は、つながる前に止まる", async () => {
    const page = await screens.owner.newPage();
    for (const url of ["https://example.com", "http://192.0.2.1"]) {
      await expect(page.goto(url, { timeout: 5_000 })).rejects.toThrow("ERR_NAME_NOT_RESOLVED");
    }
    await page.close();
  });
});
