// 画面を本物の Chrome で開くテストの土台。`npm run build` でできた本番と同じアプリを、テストの DB の写しにつないで動かす。
//   ・ログインは、本番と同じ処理（lib/auth/store）で写しの DB に記録を作り、その鍵を Chrome に渡す。アプリに抜け道は足さない
//   ・外への接続は、アプリの側（app-guard.mjs）と Chrome の側の両方で止める
//   ・CI の記録は誰でも見られるので、画面の写しは残さず、落ちたときの文からは鍵を消す
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { createEnrollment, enrollDevice, loginWithGoogle, pinLogin } from "@/lib/auth/store";
import { query } from "@/lib/db";

export type Opened = {
  /** 開き終わったときの場所（別の画面へ回されたら、その先） */
  at: string;
  headings: string[];
  /** 横にはみ出した幅（px） */
  overflow: number;
  /** 画面かアプリに出たエラー。何もなければ空 */
  problems: string[];
};

export type Screens = {
  /** 代表（Google でログイン） */
  owner: BrowserContext;
  /** 組立担当の佐藤（登録した端末で PIN。検品は任されていない） */
  assembler: BrowserContext;
  /** お客様など、ログインしていない人 */
  visitor: BrowserContext;
  /** 画面を開き、動き出すまで待って、出たものを返す。見出し（h1）のない画面は、代わりに探す文字を title に書く。contains の文字が見えていなければ problems に入る（折りたたみは開いてから見る） */
  open(who: BrowserContext, path: string, options?: { width?: number; title?: string; contains?: string[] }): Promise<Opened>;
  /** 画面を開き、動き出してから act で操作する。開いてから操作が終わるまでに出たエラーを返す */
  operate(who: BrowserContext, path: string, act: (page: Page) => Promise<void>, options?: { width?: number }): Promise<string[]>;
  /** 開けない人が、どこへ回されるかだけを見る（回された先の中身は見ない）。回されなければ、もとの場所を返す */
  sentTo(who: BrowserContext, path: string): Promise<string>;
  stop(): Promise<void>;
};

const notScreen = (what: string, error: unknown) =>
  new Error(`【テストの準備の失敗。画面の不具合ではありません】${what}\n${error instanceof Error ? error.message : String(error)}`);

async function launchChrome(): Promise<Browser> {
  // ふつうは、入っている Google Chrome を使う。別の場所のものを使うときだけ ZB_CHROME に実行ファイルを書く
  const executablePath = process.env.ZB_CHROME;
  try {
    return await chromium.launch({
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      // 名前の引き当てごと止める（画面の外で Chrome が自分でする通信も含む）。PC のプロキシの設定があっても、そこへ回さない
      // カメラは、Chrome が作る見本の映像にする（許可の確認も出さない）。PC の本物のカメラは写さない
      args: [
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
        "--no-proxy-server",
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    });
  } catch (error) {
    throw notScreen("Chrome が見つからないか、起動できません。Google Chrome を入れるか、ZB_CHROME に実行ファイルの場所を書いてください。", error);
  }
}

/**
 * 中身が出そろい、ボタンや欄が動き出すまで待つ。待ちきっても出そろわなければ false。
 * 機械が重いと、通信が終わったあとも、まだ「読み込み中…」だったり、部品（JavaScript）が動き出していなかったりする。
 * そこで見ると、見出しがないと誤って落ちるか、動き出すときのエラーを見逃す
 */
async function waitForContents(page: Page): Promise<boolean> {
  const ready = () =>
    // React が「あとから中身を入れる場所」に置く目印と、読み込み中の文字（components/ui.tsx の Loading）
    !document.querySelector("template[id^='B:']") &&
    !document.body.innerText.includes("読み込み中…") &&
    // React は、動き出した要素に __reactProps… を付ける
    [...document.querySelectorAll("a[href], button, form, input:not([type=hidden]), select, textarea")].every((e) =>
      Object.keys(e).some((key) => key.startsWith("__reactProps")),
    );
  const ok = await page.waitForFunction(ready, undefined, { timeout: 10_000 }).then(() => true, () => false);
  // 動き出した直後の処理が終わって、手が空くまで待つ
  await page.evaluate(() => new Promise((done) => requestIdleCallback(() => requestIdleCallback(done, { timeout: 2_000 }), { timeout: 2_000 })));
  return ok;
}

/** 押せる要素があるのに、React の目印（__reactProps…）が1つも付いていないか */
const hasNoMarks = (page: Page) =>
  page.evaluate(() => {
    const pressable = [...document.querySelectorAll("a[href], button, form, input:not([type=hidden]), select, textarea")];
    return pressable.length > 0 && !pressable.some((e) => Object.keys(e).some((key) => key.startsWith("__reactProps")));
  });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as AddressInfo;
  await new Promise((ok) => server.close(ok));
  return port;
}

/** 本番と同じ処理でログインの記録を作り、Cookie に入れる鍵を返す */
async function logIn() {
  const idOf = async (email: string) => (await query<{ id: number }>("SELECT id FROM core.users WHERE email = $1", [email]))[0].id;
  const owner = await loginWithGoogle("owner@zerobit.example");
  const device = await enrollDevice((await createEnrollment(await idOf("owner@zerobit.example"), "画面のテストの端末")).code);
  if (!owner || !device.ok) throw new Error("ダミーの代表のログインか、端末の登録ができません。");
  const worker = await pinLogin(device.token, await idOf("sato@zerobit.example"), "1357");
  if (!worker.ok) throw new Error(worker.message);
  return { owner: owner.token, worker: worker.issued.token, device: device.token };
}

export async function startScreens(): Promise<Screens> {
  const browser = await launchChrome();
  const files = mkdtempSync(join(tmpdir(), "zb-screens-"));
  let app: ChildProcess | undefined;
  let errors = "";
  const stop = async () => {
    await browser.close();
    if (app && app.exitCode === null && app.signalCode === null) {
      const exited = new Promise((ok) => app!.once("exit", ok));
      app.kill();
      await exited;
    }
    rmSync(files, { recursive: true, force: true });
    if (errors) throw new Error(`アプリにエラーが出ています（どの画面かは分かりません）:\n${takeErrors()}`);
  };

  // アプリに渡すのは、ここに書いた値だけ（この PC や CI の設定は引き継がない）
  const env: Record<string, string> = {
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    // コンテナと同じ UTC で動かす。日本時間の PC で流しても、日本時間に直し忘れた日時に気づけるように
    TZ: "UTC",
    PORT: String(await freePort()),
    ZB_STORAGE_DIR: join(files, "documents"),
    ZB_INBOX_DIR: join(files, "inbox"),
  };
  for (const key of ["DATABASE_URL", "DATABASE_URL_PII", "PII_ENC_KEY", "PII_HASH_KEY"]) env[key] = process.env[key]!;
  const base = `http://localhost:${env.PORT}`;
  const secrets = [env.PII_ENC_KEY, env.PII_HASH_KEY, new URL(env.DATABASE_URL).password, new URL(env.DATABASE_URL_PII).password];
  const clean = (text: string) => secrets.reduce((t, s) => t.replaceAll(s, "＊＊＊"), text).slice(0, 3000);
  const takeErrors = () => {
    const text = clean(errors);
    errors = "";
    return text;
  };

  try {
    const keys = await logIn().catch((error) => {
      throw notScreen("ログインの記録を作れません。", error);
    });
    secrets.push(...Object.values(keys));

    app = spawn(process.execPath, ["--import", pathToFileURL(resolve("src/test/screens/app-guard.mjs")).href, "server.js"], {
      cwd: resolve(".next/standalone"),
      // Next の型では NODE_ENV が要る。中身は env のとおり
      env: env as NodeJS.ProcessEnv,
      stdio: ["pipe", "ignore", "pipe"],
    });
    app.stderr!.on("data", (chunk) => (errors += chunk));
    const deadline = Date.now() + 30_000;
    while (!(await fetch(`${base}/api/health`).then((r) => r.ok, () => false))) {
      if (app.exitCode !== null || Date.now() > deadline) throw new Error(`アプリが起動しません（npm run build でできたもの）:\n${takeErrors()}`);
      await new Promise((ok) => setTimeout(ok, 50));
    }

    const signedIn = async (cookies: Record<string, string>) => {
      const context = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo", serviceWorkers: "block" });
      await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: base })));
      return context;
    };

    /** 画面を開き、動き出すまで待ってから look に渡す。その間に出たエラーを集める */
    const visit = async <T>(who: BrowserContext, path: string, width: number, look: (page: Page, ready: () => Promise<void>) => Promise<T>) => {
      const page = await who.newPage();
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(clean(`画面のエラー: ${error.message}`)));
      page.on("console", (m) => m.type() === "error" && problems.push(clean(`画面のエラー: ${m.text()}`)));
      page.on("request", (r) => {
        if (/^(https?|wss?):/.test(r.url()) && new URL(r.url()).origin !== base) problems.push(clean(`画面が外につなごうとしました: ${new URL(r.url()).host}`));
      });
      try {
        page.setDefaultTimeout(10_000);
        await page.setViewportSize({ width, height: 900 });
        // 通信が落ち着くまで待つ。見出しが出たところで見ると、ボタンなどが動き出すときのエラーを見逃す
        await page.goto(base + path, { waitUntil: "networkidle", timeout: 20_000 }).catch((error) => {
          if (!browser.isConnected()) throw notScreen("Chrome が途中で止まりました。", error);
          problems.push(clean(`開き終わりません: ${error.message.split("\n")[0]}`));
        });
        const ready = async () => {
          if (await waitForContents(page)) return;
          // エラーが出ていれば、部品（JavaScript）が動かない画面の不具合。何も出ていないのに目印がなければ、目印の名前が変わったと見る
          if (problems.length === 0 && !errors && (await hasNoMarks(page))) {
            throw notScreen("ボタンなどが動き出したかを見分けられません。", "React の目印（__reactProps…）が1つも見つかりません。React や Next を上げて名前が変わったなら、app/src/test/screens/start.ts の __reactProps を直してください。");
          }
          problems.push("中身が出そろわないか、ボタンなどが動き出しません");
        };
        await ready();
        const seen = await look(page, ready).catch((error) => {
          // 操作が途中で止まったときは、それまでに出たエラーも一緒に見せる
          throw new Error(clean([error.message, ...problems, errors].filter(Boolean).join("\n")));
        });
        // 同時に開いているほかの画面のものが混ざることがある
        if (errors) problems.push(`アプリのエラー: ${takeErrors()}`);
        return { seen, problems };
      } finally {
        await page.close();
      }
    };

    return {
      owner: await signedIn({ zb_session: keys.owner }),
      assembler: await signedIn({ zb_session: keys.worker, zb_device: keys.device }),
      visitor: await signedIn({}),
      stop,
      async open(who, path, { width = 1280, title, contains = [] } = {}) {
        const { seen: { text, ...seen }, problems } = await visit(who, path, width, async (page) => ({
          at: page.url().slice(base.length),
          headings: await (title ? page.getByRole("main").getByText(title, { exact: true }) : page.getByRole("heading", { level: 1 })).allInnerTexts(),
          overflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          text:
            contains.length > 0
              ? await page.getByRole("main").evaluate((main: HTMLElement) => {
                  for (const d of main.querySelectorAll("details")) d.open = true;
                  return main.innerText;
                })
              : "",
        }));
        const missing = contains.filter((s) => !text.includes(s));
        if (missing.length > 0) problems.push(`中身が見えません: ${missing.join(" ／ ")}`);
        return { ...seen, problems };
      },
      async operate(who, path, act, { width = 1280 } = {}) {
        const { problems } = await visit(who, path, width, async (page, ready) => {
          await act(page);
          await ready(); // 操作のあとに出た中身も、動き出すまで見る
        });
        return problems;
      },
      async sentTo(who, path) {
        const page = await who.newPage();
        try {
          await page.goto(base + path, { waitUntil: "commit" });
          // 回されないときは、待ちきってもとの場所を返す（テストの側で、開けてしまったと分かる）
          await page.waitForURL((url) => url.pathname !== path, { waitUntil: "commit", timeout: 10_000 }).catch((error) => {
            if (!browser.isConnected()) throw notScreen("Chrome が途中で止まりました。", error);
          });
          return page.url().slice(base.length);
        } finally {
          await page.close();
        }
      },
    };
  } catch (error) {
    errors = "";
    await stop();
    throw error;
  }
}
