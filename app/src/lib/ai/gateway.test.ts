// AIゲートウェイ（テスト用 DB。worker はまねる。入力は作ったダミー）
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { getDocument, intakeFile, updateDocumentMeta } from "@/lib/documents";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails, listGmailLog, useGmailForTest } from "@/lib/gmail/import";
import { completeTask, findOpenTask } from "@/lib/tasks";
import { fakeJpeg, makePdf } from "@/test/make-pdf";
import {
  authenticateWorker,
  claimJob,
  documentReadStatus,
  enqueuePing,
  enqueueReadDocument,
  enqueueReadOrderMail,
  issueWorker,
  listRecentJobs,
  listWorkers,
  localHealth,
  pinWorkerModel,
  revokeWorker,
  submitResult,
  type Worker,
} from "@/lib/ai/gateway";

const MODEL = "gemma4:12b-it-q4_K_M";
const DIGEST = "a1b2c3d4e5f6";
const hello = { model: MODEL, digest: `${DIGEST}0011223344`, version: "0.1.0", gpu: 1 };
let owner: number;
let token: string;
let worker: Worker;
let tmp: string;

const result = (jobId: number, output: string, ok = true) =>
  submitResult(worker, { jobId, ok, output, error: ok ? null : "ollama: timeout", latencyMs: 812, outputTokens: 9, model: MODEL, digest: hello.digest });

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  tmp = await mkdtemp(join(tmpdir(), "zb-ai-"));
  process.env.ZB_STORAGE_DIR = join(tmp, "storage");
  // ほかのテスト（書類の取り込み）が積んだ仕事は、ここでは片付けておく
  await withActor({ kind: "system" }, (c) =>
    c.query(`UPDATE core.ai_jobs SET status = 'failed', error = 'テストの前に片付け', finished_at = now() WHERE status IN ('queued', 'claimed')`),
  );
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
  await getPool().end();
});

describe("AIゲートウェイ", () => {
  it("worker を登録すると合言葉を1回だけ返し、DB にはハッシュだけが残る", async () => {
    const r = await issueWorker(owner, "zc-llm01");
    if (!r.ok) throw new Error(r.message);
    token = r.token;
    expect(await issueWorker(owner, "zc-llm01")).toMatchObject({ ok: false });
    const [row] = await query<{ token_sha256: string }>(`SELECT token_sha256 FROM core.ai_workers WHERE name = 'zc-llm01'`);
    expect(row.token_sha256).not.toContain(token.slice(4, 20));
    worker = (await authenticateWorker(token))!;
    expect(worker.name).toBe("zc-llm01");
    expect(await authenticateWorker("zbw_" + "x".repeat(43))).toBeNull();
  });

  it("モデルを固定するまでは仕事を渡さない。来たこととモデルの報告は残る", async () => {
    await enqueuePing(owner);
    expect(await claimJob(worker, hello)).toEqual({ status: "unpinned" });
    const w = (await listWorkers()).find((x) => x.name === "zc-llm01")!;
    expect(w).toMatchObject({ lastModel: MODEL, lastModelDigest: hello.digest, lastVersion: "0.1.0" });
    expect(w.lastSeenAt).not.toBeNull();
    expect(await pinWorkerModel(owner, w.id)).toMatchObject({ ok: true });
  });

  it("固定したモデルとちがう worker には仕事を渡さない", async () => {
    expect(await claimJob(worker, { ...hello, model: "gemma4:26b-a4b-it-q4_K_M" })).toMatchObject({ status: "model_mismatch" });
    expect(await claimJob(worker, { ...hello, digest: "ffffffffffff" })).toMatchObject({ status: "model_mismatch" });
  });

  it("動作確認の仕事を取ると、Ollama への指示（考えない・載せたまま・読める長さ8192・JSON の形）が来る。元のデータがない仕事は失敗にして次へ", async () => {
    const [gone] = await query<{ id: number }>(
      `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority) VALUES ('read_document', 'local', 'document', 999999, 1000) RETURNING id`,
    );
    const r = await claimJob(worker, hello);
    if (r.status !== "job") throw new Error(r.status);
    expect(r.job).toMatchObject({
      kind: "ping",
      model: MODEL,
      think: false,
      keep_alive: "24h",
      options: { temperature: 0, num_ctx: 8192, stop: ["<|eot|>", "<|eot_id|>", "<|end_of_text|>", "<|im_end|>"] },
      format: { properties: { category: { enum: ["delivery", "defect", "return", "other"] } } },
    });
    const messages = r.job.messages as { role: string; content: string }[];
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(await claimJob(worker, hello)).toEqual({ status: "idle" });

    expect(await result(r.job.id as number, JSON.stringify({ category: "delivery" }))).toEqual({ ok: true, status: "done" });
    const [job] = (await listRecentJobs()).filter((j) => j.id === r.job.id);
    expect(job).toMatchObject({ status: "done", result: { category: "delivery", correct: true }, latencyMs: 812, model: MODEL });
    const [call] = await query<{ route: string; model_version: string; purpose: string; contains_pii: boolean; prompt: string; input_sha256: string }>(
      `SELECT c.route, c.model_version, c.purpose, c.contains_pii, p.name || ' v' || p.version AS prompt, c.input_sha256
         FROM core.ai_calls c JOIN core.prompts p ON p.id = c.prompt_id WHERE c.purpose = 'ping' ORDER BY c.id DESC LIMIT 1`,
    );
    expect(call).toMatchObject({ route: "local", model_version: hello.digest, purpose: "ping", contains_pii: false, prompt: "ping_classify v1" });
    expect(call.input_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await listRecentJobs()).find((j) => j.id === gone.id)).toMatchObject({ status: "failed", error: "その書類はありません" });
  });

  it("出力の形がちがう・worker で失敗したときは、3回までやり直して、だめなら失敗にする。終わった仕事に結果は返せない", async () => {
    await enqueuePing(owner);
    let r = await claimJob(worker, hello);
    if (r.status !== "job") throw new Error(r.status);
    const id = r.job.id as number;
    expect(await result(id, "ちがう形")).toEqual({ ok: true, status: "retry" });
    r = await claimJob(worker, hello);
    expect(await result(id, JSON.stringify({ category: "unknown" }))).toEqual({ ok: true, status: "retry" });
    r = await claimJob(worker, hello);
    expect(await result(id, "", false)).toEqual({ ok: true, status: "failed" });
    expect((await listRecentJobs()).find((j) => j.id === id)).toMatchObject({ status: "failed", error: "ollama: timeout", attempts: 3 });
    expect(await result(id, JSON.stringify({ category: "delivery" }))).toMatchObject({ ok: false });
  });

  it("書類（文字のある PDF）：文字を渡し、読んだ値は空いている項目にだけ入れる。人が入れた値は変えない。要確認のまま", async () => {
    const pdf = makePdf(["SAMPLE SHOP", "Date 2026/11/05", "Total 12345 yen", "Thank you"]);
    const added = await intakeFile(owner, { bytes: pdf, name: "scan-ai-0001.pdf", source: "upload" });
    if (added.status !== "added") throw new Error(added.status);
    // 人が先に取引先だけ入れておく
    await withActor({ kind: "user", userId: owner }, (c) => c.query(`UPDATE core.documents SET counterparty = 'テスト入力の取引先' WHERE id = $1`, [added.id]));

    const r = await claimJob(worker, hello);
    if (r.status !== "job") throw new Error(r.status);
    expect(r.job).toMatchObject({ kind: "read_document", format: { required: ["kind", "issued_on", "counterparty", "total_amount", "invoice_reg_no"] } });
    const messages = r.job.messages as { role: string; content: string; images?: string[] }[];
    expect(messages[1].content).toContain("Total 12345 yen");
    expect(messages[1].images).toBeUndefined();

    const answer = { kind: "receipt", issued_on: "2026-11-05", counterparty: "サンプル商店", total_amount: 12345, invoice_reg_no: null };
    expect(await result(r.job.id as number, JSON.stringify(answer))).toEqual({ ok: true, status: "done" });
    const doc = (await getDocument(added.id))!;
    expect(doc).toMatchObject({ kind: "receipt", issuedOn: "2026-11-05", amount: 12345, counterparty: "テスト入力の取引先", reviewStatus: "needs_review" });
    expect(doc.aiFields).toEqual(["amount", "issued_on", "kind"]);
    expect(doc.aiReadAt).not.toBeNull();
    expect((await listRecentJobs()).find((j) => j.id === r.job.id)).toMatchObject({ result: { filled: ["issued_on", "amount", "kind"] } });
    const [call] = await query<{ contains_pii: boolean; prompt: string }>(
      `SELECT c.contains_pii, p.name || ' v' || p.version AS prompt FROM core.ai_calls c JOIN core.prompts p ON p.id = c.prompt_id
        WHERE c.purpose = 'read_document' ORDER BY c.id DESC LIMIT 1`,
    );
    expect(call).toEqual({ contains_pii: true, prompt: "read_document v1" });

    // もう一度読ませても、入っている値は変えない（入れる項目がなければ何も入れない）
    expect(await enqueueReadDocument(owner, added.id)).toMatchObject({ ok: true });
    expect(await enqueueReadDocument(owner, added.id)).toMatchObject({ ok: true, message: "もう読む順番を待っています。" });
    const again = await claimJob(worker, hello);
    if (again.status !== "job") throw new Error(again.status);
    await result(again.job.id as number, JSON.stringify({ ...answer, total_amount: 99999, issued_on: "2026-11-06" }));
    expect(await getDocument(added.id)).toMatchObject({ issuedOn: "2026-11-05", amount: 12345 });

    // 形がちがう値（未来の日付・金額が文字）は入れない
    await withActor({ kind: "user", userId: owner }, (c) => c.query(`UPDATE core.documents SET issued_on = NULL, amount = NULL WHERE id = $1`, [added.id]));
    await enqueueReadDocument(owner, added.id);
    const bad = await claimJob(worker, hello);
    if (bad.status !== "job") throw new Error(bad.status);
    await result(bad.job.id as number, JSON.stringify({ ...answer, issued_on: "2099-01-01", total_amount: "12345" }));
    expect(await getDocument(added.id)).toMatchObject({ issuedOn: null, amount: null });

    // 人が見て保存したら、AI が読んだ印は外す
    const d = (await getDocument(added.id))!;
    await updateDocumentMeta(owner, added.id, { kind: "receipt", issuedOn: "2026-11-05", counterparty: d.counterparty, amount: 12345, invoiceRegNo: null }, false);
    expect(await getDocument(added.id)).toMatchObject({ aiFields: [] });
  });

  it("書類（写真）：画像を渡す。画像を渡せない古い worker には渡さず、列に残す。読んでいる間に確認済みになったら変えない", async () => {
    const added = await intakeFile(owner, { bytes: fakeJpeg(4242), name: "IMG_0001.jpg", source: "upload" });
    if (added.status !== "added") throw new Error(added.status);
    expect(await claimJob(worker, hello)).toEqual({ status: "idle" }); // worker 0.1.0
    expect(await documentReadStatus(added.id)).toMatchObject({ status: "queued", error: expect.stringContaining("0.3.0") });

    const r = await claimJob(worker, { ...hello, version: "0.3.0" });
    if (r.status !== "job") throw new Error(r.status);
    const messages = r.job.messages as { role: string; content: string; images?: string[] }[];
    expect(messages[1].images).toEqual([Buffer.from(fakeJpeg(4242)).toString("base64")]);
    expect((await listRecentJobs()).find((j) => j.id === r.job.id)).toMatchObject({ attempts: 1 });

    await withActor({ kind: "user", userId: owner }, (c) => c.query(`UPDATE core.documents SET review_status = 'done', kind = 'warranty_card' WHERE id = $1`, [added.id]));
    await result(r.job.id as number, JSON.stringify({ kind: "receipt", issued_on: "2026-11-05", counterparty: "サンプル商店", total_amount: 500, invoice_reg_no: null }));
    expect(await getDocument(added.id)).toMatchObject({ kind: "warranty_card", amount: null, aiFields: [] });
    expect(await enqueueReadDocument(owner, added.id)).toMatchObject({ ok: false });
  });

  it("文字のない PDF（スキャン）は、まだ読めないので失敗にして理由を残す", async () => {
    const added = await intakeFile(owner, { bytes: makePdf([]), name: "scan-ai-0002.pdf", source: "upload" });
    if (added.status !== "added") throw new Error(added.status);
    expect(await claimJob(worker, hello)).toEqual({ status: "idle" });
    expect(await documentReadStatus(added.id)).toMatchObject({ status: "failed", error: expect.stringContaining("文字のない PDF") });
  });

  it("読めなかったショップの注文確認メール：Gmail から読み直して渡し、読めたら下書きを作る（本文・商品名は仕事の記録に残さない）", async () => {
    const config = gmailConfigFromEnv({
      GOOGLE_CLIENT_ID: "cid",
      GOOGLE_CLIENT_SECRET: "cs",
      GMAIL_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
      AUTH_ALLOWED_DOMAIN: "zerobit.example",
    })!;
    await saveGmailConnection(owner, config, "1//RT-ai-test", "shiire@zerobit.example");
    // 作ったダミーのメール（決まった形では読めないコジマネットの注文確認と、形の変わった発送のお知らせ）
    const orderMail = [
      "コジマネット",
      "テスト 太郎 様",
      "このたびはご注文ありがとうございます。",
      "ご注文番号 KJ-0000-0001（2026年12月1日）",
      "テスト用 SSD 1TB ×2 …… 29,600円",
      "送料 …… 1,200円",
      "お支払い合計 30,800円（クレジットカード）",
      "お届け先 〒100-0000 テスト県テスト市1-2-3",
    ].join("\n");
    const otherMail = ["コジマネット", "テスト 太郎 様", "ご注文ありがとうございました。またのご利用をお待ちしております。"].join("\n");
    // 形の変わったソフマップの発送のお知らせ（＜ご注文番号＞の書き方が変わった）
    const shippedMail = [
      "ソフマップ・ドットコム",
      "テスト 太郎 様",
      "ご注文の商品を発送しました。",
      "ご注文番号：87654321",
      "配送会社：佐川急便",
      "お問い合わせ番号：3333-4444-5555",
    ].join("\n");
    const b64 = (t: string) => Buffer.from(t, "utf8").toString("base64url");
    const mails: Record<string, unknown> = {
      "18d00000000000a1": { id: "18d00000000000a1", internalDate: "1764900000000", payload: { mimeType: "text/plain", body: { data: b64(orderMail) } } },
      "18d00000000000a2": { id: "18d00000000000a2", internalDate: "1764900000000", payload: { mimeType: "text/plain", body: { data: b64(otherMail) } } },
      "18d00000000000a3": { id: "18d00000000000a3", internalDate: "1764900000000", payload: { mimeType: "text/plain", body: { data: b64(shippedMail) } } },
    };
    const fakeGoogle = (async (input: string | URL) => {
      const url = new URL(String(input));
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
      if (url.pathname.endsWith("/messages")) return json({ messages: Object.keys(mails).map((id) => ({ id })) });
      const id = url.pathname.split("/").pop()!;
      return json(mails[id] ?? {}, mails[id] ? 200 : 404);
    }) as unknown as typeof fetch;
    useGmailForTest(config, fakeGoogle);

    const imported = await importPurchaseMails(config, { kind: "system" }, "scheduled", 3, fakeGoogle);
    expect(imported).toMatchObject({ ok: true, summary: { errors: 3 } });
    const rows = (await listGmailLog()).filter((l) => l.messageId in mails);
    expect(rows.map((r) => [r.messageId, r.result, r.shop, r.aiJob?.status]).sort()).toEqual([
      ["18d00000000000a1", "error", "コジマネット", "queued"],
      ["18d00000000000a2", "error", "コジマネット", "queued"],
      ["18d00000000000a3", "error", "ソフマップ", "queued"], // 発送のメールとは分かったが、番号が読めなかった
    ]);

    // 1通目：注文確認メール
    const r = await claimJob(worker, hello);
    if (r.status !== "job") throw new Error(r.status);
    expect(r.job).toMatchObject({ kind: "read_order_mail", format: { required: expect.arrayContaining(["mail_type", "lines"]) } });
    const messages = r.job.messages as { content: string }[];
    expect(messages[1].content).toContain("ショップ：コジマネット");
    expect(messages[1].content).toContain("KJ-0000-0001");
    const first = rows.find((x) => x.messageId === "18d00000000000a1")!;
    const answer = {
      mail_type: "order",
      order_no: "KJ-0000-0001",
      ordered_on: "2026-12-01",
      payment: "card",
      total: 30800,
      tax: null,
      lines: [
        { description: "テスト用 SSD 1TB", qty: 2, unit_price: 14800, line_total: 29600, kind: "item" },
        { description: "送料", qty: 1, unit_price: null, line_total: 1200, kind: "fee" },
        { description: "テスト 太郎 様", qty: 1, unit_price: null, line_total: 0, kind: "item" },
      ],
      shipments: [],
    };
    // 2通目より先に、1通目を取ったか（同じ時刻に積んだので、番号の順）
    const firstJobId = (await listRecentJobs()).find((j) => j.kind === "read_order_mail" && j.subjectId === first.id)!.id;
    expect(r.job.id).toBe(firstJobId);
    expect(await result(r.job.id as number, JSON.stringify(answer))).toEqual({ ok: true, status: "done" });

    const [draft] = await query<{ id: number; parser: string; supplier_order_no: string; total_amount: number; lines: { description: string }[]; issues: string[]; source_ref: string }>(
      `SELECT id, parser, supplier_order_no, total_amount, lines, issues, source_ref FROM core.purchase_drafts WHERE source_ref = 'gmail:18d00000000000a1'`,
    );
    expect(draft).toMatchObject({ parser: "kojima", supplier_order_no: "KJ-0000-0001", total_amount: 30800 });
    expect(draft.lines.map((l) => l.description)).toEqual(["テスト用 SSD 1TB", "送料"]); // 宛名らしい行は入れない
    expect(draft.issues[0]).toContain("AI が読んだ注文");
    expect(draft.issues.some((i) => i.includes("1行は、形がおかしい"))).toBe(true);
    const job = (await listRecentJobs()).find((j) => j.id === r.job.id)!;
    expect(job.result).toEqual({ mailType: "order", draftId: draft.id, lines: 2, dropped: 1, issues: 1 });
    expect(JSON.stringify(job)).not.toContain("SSD");
    const after = (await listGmailLog()).find((l) => l.messageId === "18d00000000000a1")!;
    expect(after).toMatchObject({ result: "draft", draftId: draft.id, aiJob: { status: "done" } });
    expect(after.aiReadAt).not.toBeNull();
    const [todo] = await query<{ status: string }>(`SELECT status FROM core.tasks WHERE source_ref = 'purchase-drafts:open' ORDER BY id DESC LIMIT 1`);
    expect(todo.status).toBe("todo");
    expect(await enqueueReadOrderMail(owner, first.id)).toMatchObject({ ok: false });

    // 2通目：注文・発送のメールではない（読めないままにして、見立てを残す）
    const r2 = await claimJob(worker, hello);
    if (r2.status !== "job") throw new Error(r2.status);
    const empty = { order_no: null, ordered_on: null, payment: null, total: null, tax: null, lines: [], shipments: [] };
    await result(r2.job.id as number, JSON.stringify({ ...empty, mail_type: "other" }));
    const second = (await listGmailLog()).find((l) => l.messageId === "18d00000000000a2")!;
    expect(second).toMatchObject({ result: "error", detail: expect.stringContaining("注文・発送のメールではない") });
    expect(second.aiReadAt).not.toBeNull();

    // 3通目：発送のお知らせ。本文に書いてある注文番号・追跡番号だけを知らせにする（作った番号は入れない）
    const r3 = await claimJob(worker, hello);
    if (r3.status !== "job") throw new Error(r3.status);
    expect((r3.job.messages as { content: string }[])[1].content).toContain("ショップ：ソフマップ");
    await result(
      r3.job.id as number,
      JSON.stringify({
        ...empty,
        mail_type: "shipping",
        shipments: [
          { order_no: "87654321", carrier: "sagawa", tracking_no: "3333-4444-5555" },
          { order_no: "87654321", carrier: "sagawa", tracking_no: "999988887777" },
        ],
      }),
    );
    const third = (await listGmailLog()).find((l) => l.messageId === "18d00000000000a3")!;
    expect(third).toMatchObject({ result: "shipping", detail: "ソフマップ：AI が読んだ発送の知らせ（1個口）" });
    const events = await query<{ supplier_name: string; order_no: string; carrier: string; tracking_no: string; by_ai: boolean; status: string }>(
      `SELECT supplier_name, order_no, carrier, tracking_no, by_ai, status FROM core.purchase_mail_events WHERE message_id = '18d00000000000a3'`,
    );
    expect(events).toEqual([
      { supplier_name: "ソフマップ", order_no: "87654321", carrier: "sagawa", tracking_no: "333344445555", by_ai: true, status: "waiting" },
    ]);
    expect((await listRecentJobs()).find((j) => j.id === r3.job.id)!.result).toEqual({ mailType: "shipping", events: 1, dropped: 1 });

    // 読んでいる間に Gmail で消されたら、番号を確かめられないので入れずにやり直し。取りに来たときにもなければ失敗にする
    expect(await enqueueReadOrderMail(owner, second.id)).toMatchObject({ ok: true });
    const r4 = await claimJob(worker, hello);
    if (r4.status !== "job") throw new Error(r4.status);
    delete mails["18d00000000000a2"];
    expect(await result(r4.job.id as number, JSON.stringify({ ...empty, mail_type: "other" }))).toEqual({ ok: true, status: "retry" });
    expect((await listRecentJobs()).find((j) => j.id === r4.job.id)).toMatchObject({ status: "queued", error: expect.stringContaining("消された") });
    expect(await claimJob(worker, hello)).toEqual({ status: "idle" });
    expect((await listGmailLog()).find((l) => l.messageId === "18d00000000000a2")!.aiJob).toMatchObject({ status: "failed", error: expect.stringContaining("消された") });

    // 後片付け：このテストで出た ToDo（読めないメール）は閉じておく（ほかのテストが自分の ToDo を確かめるため）
    await withActor({ kind: "system" }, async (c) => {
      const t = await findOpenTask(c, "system", "gmail:unreadable");
      if (t) await completeTask(c, { kind: "system" }, t.id, null, { auto: true });
    });
  });

  it("仕事が待っているのに worker が来なければ「止まっている」。止めた worker は通さない", async () => {
    await enqueuePing(owner);
    await query(`UPDATE core.ai_jobs SET created_at = now() - interval '30 minutes' WHERE kind = 'ping' AND status = 'queued'`);
    expect((await localHealth()).stale).toBe(false); // さっき来たばかり
    await query(`UPDATE core.ai_workers SET last_seen_at = now() - interval '30 minutes'`);
    // 待っている仕事は、ほかのテストが同時に積んだものも数える（1つ以上）
    const h = await localHealth();
    expect(h.stale).toBe(true);
    expect(h.waiting).toBeGreaterThanOrEqual(1);
    // 来ていても、GPU に全部載っていなければ知らせる（報告がないときは前の値のまま）
    expect((await localHealth()).offGpu).toEqual([]);
    expect(await claimJob(worker, { ...hello, gpu: 0 })).toMatchObject({ status: "job" });
    expect((await localHealth()).offGpu).toEqual([{ name: "zc-llm01", share: 0 }]);
    await claimJob(worker, { ...hello, gpu: null });
    expect((await localHealth()).offGpu).toEqual([{ name: "zc-llm01", share: 0 }]);
    await claimJob(worker, hello);
    expect((await localHealth()).offGpu).toEqual([]);
    expect(await revokeWorker(owner, worker.id)).toMatchObject({ ok: true });
    expect(await authenticateWorker(token)).toBeNull();
  });
});
