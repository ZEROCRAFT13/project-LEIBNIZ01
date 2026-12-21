import "server-only";
import type { PoolClient } from "pg";
import { query, withActor, type Actor } from "@/lib/db";
import {
  GPU_SHARE_OK,
  inputSha256,
  MIN_VERSION_FOR_IMAGES,
  versionAtLeast,
  LEASE_MINUTES,
  MAX_ATTEMPTS,
  modelMatches,
  newWorkerToken,
  OLLAMA_OPTIONS,
  parseModelOutput,
  parseWorkerName,
  tokenSha256,
  WORKER_STALE_MINUTES,
  type WorkerHello,
} from "@/lib/ai/gateway-calc";
import { AcceptError, JOB_KINDS, supportedKinds, type Prompt } from "@/lib/ai/jobs";
import { enqueueOrderMailJob } from "@/lib/gmail/import";

// AIゲートウェイ：事務所のローカルLLMサーバー（worker）が仕事を取りに来て、結果を返す（仕様書 7章、ルール3）。
//   ・仕事の入力は DB に残さない。取りに来たときに組み立てて渡し、ハッシュだけを残す
//   ・固定したモデル（名前と ID）に合う worker にだけ仕事を渡す
//   ・呼び出しはすべて core.ai_calls に、モデル・ID・プロンプトの版と一緒に残す
//   ・worker の操作は実行者「ai」、代表の操作は「user」で記録する（ルール7）

type Result = { ok: true; message: string } | { ok: false; message: string };

export type Worker = { id: number; name: string };

/** 合言葉から worker を探す（止めた worker は通さない） */
export async function authenticateWorker(token: string): Promise<Worker | null> {
  const [w] = await query<Worker>(`SELECT id, name FROM core.ai_workers WHERE token_sha256 = $1 AND revoked_at IS NULL`, [tokenSha256(token)]);
  return w ?? null;
}

/** プロンプトを core.prompts に残して ID を返す。同じ名前・版で中身がちがえば止める（版を上げずに変えない） */
export async function promptId(c: PoolClient, p: Prompt): Promise<number> {
  await c.query(`INSERT INTO core.prompts (name, version, body) VALUES ($1, $2, $3) ON CONFLICT (name, version) DO NOTHING`, [p.name, p.version, p.body]);
  const r = await c.query<{ id: number; body: string }>(`SELECT id, body FROM core.prompts WHERE name = $1 AND version = $2`, [p.name, p.version]);
  if (r.rows[0].body !== p.body) throw new Error(`プロンプト ${p.name} v${p.version} の中身が、記録とちがいます。版を上げてください。`);
  return r.rows[0].id;
}

export type ClaimResponse =
  | { status: "job"; job: Record<string, unknown> }
  | { status: "idle" }
  | { status: "unpinned" }
  | { status: "model_mismatch"; expected: { model: string; digest: string } };

/** worker が仕事を1件取る。取りに来たこと（と報告したモデル）を記録する */
export async function claimJob(worker: Worker, hello: WorkerHello): Promise<ClaimResponse> {
  return withActor({ kind: "ai" }, async (c) => {
    await c.query(
      `UPDATE core.ai_workers SET last_seen_at = now(), last_model = $2, last_model_digest = $3, last_version = $4,
              last_gpu_share = coalesce($5, last_gpu_share) WHERE id = $1`,
      [worker.id, hello.model, hello.digest, hello.version, hello.gpu],
    );
    const pin = (await c.query<{ model: string; digest: string }>(`SELECT model, digest FROM core.ai_local_model WHERE id = 1`)).rows[0];
    if (!pin) return { status: "unpinned" };
    if (!modelMatches(pin, hello)) return { status: "model_mismatch", expected: pin };

    // 時間内に終わらず、決まった回数を使い切った仕事は失敗にする
    await c.query(
      `UPDATE core.ai_jobs SET status = 'failed', error = '時間内に終わりませんでした', finished_at = now()
        WHERE route = 'local' AND status = 'claimed' AND lease_until < now() AND attempts >= $1`,
      [MAX_ATTEMPTS],
    );
    const skip: number[] = []; // この回で取れなかった仕事（古い worker では読めない画像など）
    for (let tries = 0; tries < 5; tries++) {
      const r = await c.query<{ id: number; kind: string; subject_type: string; subject_id: number }>(
        `UPDATE core.ai_jobs j
            SET status = 'claimed', claimed_by = $1, lease_until = now() + make_interval(mins => $3), attempts = j.attempts + 1, error = NULL
          WHERE j.id = (
            SELECT id FROM core.ai_jobs
             WHERE route = 'local' AND kind = ANY($2::text[]) AND attempts < $4 AND NOT (id = ANY($5::bigint[]))
               AND (status = 'queued' OR (status = 'claimed' AND lease_until < now()))
             ORDER BY priority DESC, created_at LIMIT 1
             FOR UPDATE SKIP LOCKED)
          RETURNING j.id, j.kind, j.subject_type, j.subject_id`,
        [worker.name, supportedKinds(), LEASE_MINUTES, MAX_ATTEMPTS, skip],
      );
      const job = r.rows[0];
      if (!job) return { status: "idle" };
      const kind = JOB_KINDS[job.kind];
      const built = await kind.build(c, { subjectType: job.subject_type, subjectId: job.subject_id });
      if ("error" in built) {
        await c.query(`UPDATE core.ai_jobs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [job.id, built.error.slice(0, 300)]);
        continue;
      }
      // 画像を渡す仕事は、画像を Ollama に渡せる版の worker にだけ渡す（古い worker なら列に戻し、回数も戻す）
      if (built.messages.some((m) => m.images?.length) && !versionAtLeast(hello.version, MIN_VERSION_FOR_IMAGES)) {
        await c.query(
          `UPDATE core.ai_jobs SET status = 'queued', claimed_by = NULL, lease_until = NULL, attempts = attempts - 1,
                  error = $2 WHERE id = $1`,
          [job.id, `画像を読むには worker を ${MIN_VERSION_FOR_IMAGES} 以上にしてください`],
        );
        skip.push(job.id);
        continue;
      }
      await promptId(c, kind.prompt);
      await c.query(`UPDATE core.ai_jobs SET input_sha256 = $2 WHERE id = $1`, [job.id, inputSha256(built.messages)]);
      return {
        status: "job",
        job: { id: job.id, kind: job.kind, model: pin.model, messages: built.messages, format: built.format, ...OLLAMA_OPTIONS },
      };
    }
    return { status: "idle" };
  });
}

export type WorkerResult = {
  jobId: number;
  ok: boolean;
  output: string | null;
  error: string | null;
  latencyMs: number;
  outputTokens: number | null;
  model: string;
  digest: string;
};

export function parseWorkerResult(body: unknown): WorkerResult | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const jobId = Number(b.jobId);
  const latencyMs = Number(b.latencyMs);
  const outputTokens = b.outputTokens === undefined || b.outputTokens === null ? null : Number(b.outputTokens);
  if (!Number.isSafeInteger(jobId) || jobId <= 0 || typeof b.ok !== "boolean") return null;
  if (!Number.isInteger(latencyMs) || latencyMs < 0 || latencyMs > 3_600_000) return null;
  if (outputTokens !== null && (!Number.isInteger(outputTokens) || outputTokens < 0)) return null;
  const output = typeof b.output === "string" && b.output.length <= 64_000 ? b.output : null;
  if (b.ok && output === null) return null;
  const error = typeof b.error === "string" ? b.error.slice(0, 300) : null;
  const model = typeof b.model === "string" ? b.model.slice(0, 100) : "";
  const digest = typeof b.digest === "string" ? b.digest.toLowerCase().replace(/^sha256:/, "") : "";
  if (!model || !/^[0-9a-f]{12,64}$/.test(digest)) return null;
  return { jobId, ok: b.ok, output, error, latencyMs, outputTokens, model, digest };
}

/** worker が結果を返す。記録してから、種類ごとに結果を確かめて残す。失敗は決まった回数までやり直す */
export async function submitResult(worker: Worker, r: WorkerResult): Promise<{ ok: true; status: "done" | "retry" | "failed" } | { ok: false; message: string }> {
  return withActor({ kind: "ai" }, async (c) => {
    const j = await c.query<{ id: number; kind: string; subject_type: string; subject_id: number; attempts: number; input_sha256: string | null }>(
      `SELECT id, kind, subject_type, subject_id, attempts, input_sha256 FROM core.ai_jobs
        WHERE id = $1 AND claimed_by = $2 AND status = 'claimed' FOR UPDATE`,
      [r.jobId, worker.name],
    );
    const job = j.rows[0];
    if (!job) return { ok: false, message: "その仕事は、この worker が取ったものではないか、もう終わっています。" };
    const kind = JOB_KINDS[job.kind];
    if (!kind) return { ok: false, message: "扱えない種類の仕事です。" };

    let result: Record<string, unknown> | null = null;
    let error = r.ok ? null : r.error || "worker で失敗しました";
    if (r.ok) {
      // 結果を入れる途中で失敗したら、入れかけたものは戻す（仕事と呼び出しの記録は残す）
      await c.query("SAVEPOINT accept_result");
      let reason: string | null = null;
      try {
        result = await kind.accept(c, { subjectType: job.subject_type, subjectId: job.subject_id }, parseModelOutput(r.output ?? ""));
        await c.query("RELEASE SAVEPOINT accept_result");
      } catch (e) {
        await c.query("ROLLBACK TO SAVEPOINT accept_result");
        result = null;
        if (e instanceof AcceptError) reason = e.message.slice(0, 300);
      }
      if (!result) error = reason ?? "出力の形が決まりと合いません";
    }
    const call = await c.query<{ id: number }>(
      `INSERT INTO core.ai_calls (route, model, model_version, prompt_id, purpose, contains_pii, masked, status, input_sha256, latency_ms, error, worker_id, output_tokens)
       VALUES ('local', $1, $2, $3, $4, $5, false, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [r.model, r.digest, await promptId(c, kind.prompt), job.kind, kind.containsPii, error ? "error" : "ok", job.input_sha256, r.latencyMs, error, worker.id, r.outputTokens],
    );
    if (!error) {
      await c.query(
        `UPDATE core.ai_jobs SET status = 'done', result = $2, ai_call_id = $3, finished_at = now(), lease_until = NULL WHERE id = $1`,
        [job.id, JSON.stringify(result), call.rows[0].id],
      );
      if (kind.linkCall && result) await kind.linkCall(c, { subjectType: job.subject_type, subjectId: job.subject_id }, result, call.rows[0].id);
      return { ok: true, status: "done" };
    }
    if (job.attempts < MAX_ATTEMPTS) {
      await c.query(
        `UPDATE core.ai_jobs SET status = 'queued', claimed_by = NULL, lease_until = NULL, error = $2, ai_call_id = $3 WHERE id = $1`,
        [job.id, error, call.rows[0].id],
      );
      return { ok: true, status: "retry" };
    }
    await c.query(
      `UPDATE core.ai_jobs SET status = 'failed', error = $2, ai_call_id = $3, finished_at = now(), lease_until = NULL WHERE id = $1`,
      [job.id, error, call.rows[0].id],
    );
    return { ok: true, status: "failed" };
  });
}

// ---------- 設定画面（代表） ----------

export type WorkerRow = {
  id: number;
  name: string;
  createdAt: Date;
  revokedAt: Date | null;
  lastSeenAt: Date | null;
  lastModel: string | null;
  lastModelDigest: string | null;
  lastVersion: string | null;
  /** 使うモデルのうち GPU に載っている割合（最後に報告された値） */
  lastGpuShare: number | null;
};

export async function listWorkers(): Promise<WorkerRow[]> {
  return query<WorkerRow>(
    `SELECT id, name, created_at AS "createdAt", revoked_at AS "revokedAt", last_seen_at AS "lastSeenAt",
            last_model AS "lastModel", last_model_digest AS "lastModelDigest", last_version AS "lastVersion",
            last_gpu_share AS "lastGpuShare"
       FROM core.ai_workers ORDER BY revoked_at IS NOT NULL, name`,
  );
}

/** worker を登録し、合言葉を返す（この1回だけ。DB にはハッシュだけを残す） */
export async function issueWorker(actorId: number, rawName: unknown): Promise<{ ok: true; name: string; token: string } | { ok: false; message: string }> {
  const name = parseWorkerName(rawName);
  if (!name.ok) return name;
  const token = newWorkerToken();
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(
      `INSERT INTO core.ai_workers (name, token_sha256, created_by) VALUES ($1, $2, $3) ON CONFLICT (name) DO NOTHING`,
      [name.value, tokenSha256(token), actorId],
    );
    if (r.rowCount !== 1) return { ok: false, message: `「${name.value}」はもう登録されています（合言葉を作り直すなら、止めてから別の名前で登録してください）。` };
    return { ok: true, name: name.value, token };
  });
}

export async function revokeWorker(actorId: number, id: number): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(`UPDATE core.ai_workers SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]),
  );
  if (r.rowCount !== 1) return { ok: false, message: "その worker はありません（もう止めたかもしれません）。" };
  return { ok: true, message: "止めました。この合言葉ではもう仕事を取れません。" };
}

export async function getLocalModel(): Promise<{ model: string; digest: string; pinnedAt: Date } | null> {
  const [r] = await query<{ model: string; digest: string; pinnedAt: Date }>(`SELECT model, digest, pinned_at AS "pinnedAt" FROM core.ai_local_model WHERE id = 1`);
  return r ?? null;
}

/** worker が最後に報告したモデルを、使うモデルとして固定する */
export async function pinWorkerModel(actorId: number, workerId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const w = await c.query<{ m: string | null; d: string | null }>(
      `SELECT last_model AS m, last_model_digest AS d FROM core.ai_workers WHERE id = $1 AND revoked_at IS NULL`,
      [workerId],
    );
    const row = w.rows[0];
    if (!row?.m || !row.d) return { ok: false, message: "この worker はまだモデルを報告していません（一度取りに来てから固定できます）。" };
    await c.query(
      `INSERT INTO core.ai_local_model (id, model, digest, pinned_by) VALUES (1, $1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET model = EXCLUDED.model, digest = EXCLUDED.digest, pinned_by = EXCLUDED.pinned_by, pinned_at = now()`,
      [row.m, row.d, actorId],
    );
    return { ok: true, message: `${row.m}（${row.d.slice(0, 12)}）を固定しました。` };
  });
}

/** 動作確認の仕事を積む */
export async function enqueuePing(actorId: number): Promise<Result> {
  await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(`INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority, created_by) VALUES ('ping', 'local', 'ping', 0, 100, $1)`, [actorId]),
  );
  return { ok: true, message: "動作確認の仕事を積みました。worker が取りに来ると結果が出ます。" };
}

export type JobRow = {
  id: number;
  kind: string;
  subjectType: string;
  subjectId: number;
  status: string;
  attempts: number;
  claimedBy: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  result: Record<string, unknown> | null;
  error: string | null;
  latencyMs: number | null;
  /** 書いたトークン数（裏で考えていると、短い答えでも多くなる） */
  outputTokens: number | null;
  model: string | null;
};

export async function listRecentJobs(limit = 30): Promise<JobRow[]> {
  return query<JobRow>(
    `SELECT j.id, j.kind, j.subject_type AS "subjectType", j.subject_id::int AS "subjectId", j.status, j.attempts, j.claimed_by AS "claimedBy", j.created_at AS "createdAt", j.finished_at AS "finishedAt",
            j.result, j.error, c.latency_ms AS "latencyMs", c.output_tokens AS "outputTokens", c.model
       FROM core.ai_jobs j LEFT JOIN core.ai_calls c ON c.id = j.ai_call_id
      WHERE j.route = 'local'
      ORDER BY j.created_at DESC, j.id DESC LIMIT $1`,
    [limit],
  );
}

export type LocalHealth = {
  lastSeenAt: Date | null;
  waiting: number;
  oldestWaitingAt: Date | null;
  stale: boolean;
  /** 最近（10分以内）来た worker のうち、GPU に全部載っていないもの */
  offGpu: { name: string; share: number }[];
};

/** ローカルLLMの様子：worker が最後に来た時刻と、待っている仕事。仕事が待っているのに来ていなければ stale。GPU で動いていない worker */
export async function localHealth(): Promise<LocalHealth> {
  const offGpu = await query<{ name: string; share: number }>(
    `SELECT name, last_gpu_share AS share FROM core.ai_workers
      WHERE revoked_at IS NULL AND last_seen_at > now() - make_interval(mins => $1) AND last_gpu_share < $2
      ORDER BY name`,
    [WORKER_STALE_MINUTES, GPU_SHARE_OK],
  );
  const [r] = await query<Omit<LocalHealth, "offGpu">>(
    `SELECT (SELECT max(last_seen_at) FROM core.ai_workers WHERE revoked_at IS NULL) AS "lastSeenAt",
            count(*)::int AS waiting, min(created_at) AS "oldestWaitingAt",
            (count(*) > 0
             AND min(created_at) < now() - make_interval(mins => $2)
             AND coalesce((SELECT max(last_seen_at) FROM core.ai_workers WHERE revoked_at IS NULL) < now() - make_interval(mins => $2), true)) AS stale
       FROM core.ai_jobs WHERE route = 'local' AND status = 'queued' AND kind = ANY($1::text[])`,
    [supportedKinds(), WORKER_STALE_MINUTES],
  );
  return { ...r, offGpu };
}

/** 書類をローカルLLMにもう一度読ませる（待っている・読んでいる仕事があれば積まない） */
export async function enqueueReadDocument(actorId: number, documentId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const d = await c.query<{ review_status: string }>(`SELECT review_status FROM core.documents WHERE id = $1`, [documentId]);
    if (!d.rows[0]) return { ok: false, message: "その書類はありません。" };
    if (d.rows[0].review_status === "done") return { ok: false, message: "確認済みの書類は読み直しません。" };
    const open = await c.query(
      `SELECT 1 FROM core.ai_jobs WHERE kind = 'read_document' AND subject_type = 'document' AND subject_id = $1 AND status IN ('queued', 'claimed')`,
      [documentId],
    );
    if (open.rowCount) return { ok: true, message: "もう読む順番を待っています。" };
    await c.query(
      `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, created_by) VALUES ('read_document', 'local', 'document', $1, $2)`,
      [documentId, actorId],
    );
    return { ok: true, message: "ローカルLLMに読ませる仕事を積みました。数十秒で、空いている項目に入ります。" };
  });
}

/** 書類の読み取りの様子（書類の画面に出す）：待っている・失敗した理由 */
export async function documentReadStatus(documentId: number): Promise<{ status: string; error: string | null } | null> {
  const [r] = await query<{ status: string; error: string | null }>(
    `SELECT status, error FROM core.ai_jobs WHERE kind = 'read_document' AND subject_type = 'document' AND subject_id = $1
      ORDER BY id DESC LIMIT 1`,
    [documentId],
  );
  return r ?? null;
}

/** 読めなかったショップのメールを、ローカルLLMにもう一度読ませる */
export async function enqueueReadOrderMail(actorId: number, gmailMessageRowId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const m = await c.query<{ result: string }>(`SELECT result FROM core.gmail_messages WHERE id = $1`, [gmailMessageRowId]);
    if (!m.rows[0]) return { ok: false, message: "そのメールの記録はありません。" };
    if (m.rows[0].result !== "error") return { ok: false, message: "読めなかったメールだけを読ませられます。" };
    const added = await enqueueOrderMailJob(c, gmailMessageRowId, actorId);
    return {
      ok: true,
      message: added ? "ローカルLLMに読ませる仕事を積みました。読めれば下書きができます。" : "もう読む順番を待っています。",
    };
  });
}

// ---------- 受信箱の返信の下書き（ローカルLLM） ----------

/**
 * 会話の返信の下書きを、ローカルLLMに頼む（待っている仕事・書きかけの返信があれば積まない）。
 * Amazon は返信の期限（24時間）があるので先にする
 */
export async function enqueueReplyDraft(actor: Actor, conversationId: number): Promise<Result> {
  if (!(await getLocalModel())) return { ok: false, message: "ローカルLLM の準備ができていません（設定 → ローカルLLM でモデルを固定してください）。" };
  return withActor(actor, async (c) => {
    const [cv] = (
      await c.query<{ channel: string; status: string; open_reply: boolean }>(
        `SELECT channel, status,
                EXISTS (SELECT 1 FROM core.messages m WHERE m.conversation_id = cv.id AND m.direction = 'out' AND m.status IN ('draft', 'approved')) AS open_reply
           FROM core.conversations cv WHERE id = $1`,
        [conversationId],
      )
    ).rows;
    if (!cv) return { ok: false, message: "会話が見つかりません。" };
    if (cv.channel === "line") return { ok: false, message: "LINE の下書きはまだ作れません。" };
    if (cv.status !== "needs_reply") return { ok: false, message: "返信待ちの会話だけ、下書きを頼めます。" };
    if (cv.open_reply) return { ok: false, message: "もう返信の下書きがあります（作り直すときは、先に破棄してください）。" };
    const open = await c.query(
      `SELECT 1 FROM core.ai_jobs WHERE kind = 'draft_reply' AND subject_type = 'conversation' AND subject_id = $1 AND status IN ('queued', 'claimed')`,
      [conversationId],
    );
    if (open.rowCount) return { ok: true, message: "もう下書きを作る順番を待っています。" };
    await c.query(
      `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority, created_by) VALUES ('draft_reply', 'local', 'conversation', $1, $2, $3)`,
      [conversationId, cv.channel === "amazon" ? 10 : 5, actor.kind === "user" ? actor.userId : null],
    );
    return { ok: true, message: "ローカルLLMに下書きを頼みました。数十秒で返信の欄に入ります。" };
  });
}

/** 新しく届いたメッセージの会話に、下書きを頼む（取り込みのあと。ローカルLLMのモデルを固定していなければ頼まない） */
export async function enqueueReplyDraftsAfterImport(conversationIds: number[]): Promise<number> {
  if (conversationIds.length === 0 || !(await getLocalModel())) return 0;
  let n = 0;
  for (const id of [...new Set(conversationIds)]) {
    const r = await enqueueReplyDraft({ kind: "system" }, id).catch(() => null);
    if (r?.ok && r.message.startsWith("ローカルLLMに")) n += 1;
  }
  return n;
}

/** ルールで決めきれなかった新しい Gmail の会話を、ローカルLLMに仕分けさせる（モデルを固定していなければ頼まない＝受信箱に残る） */
export async function enqueueClassifyAfterImport(conversationIds: number[]): Promise<number> {
  if (conversationIds.length === 0 || !(await getLocalModel())) return 0;
  let n = 0;
  await withActor({ kind: "system" }, async (c) => {
    for (const id of [...new Set(conversationIds)]) {
      const r = await c.query(
        `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority)
         SELECT 'classify_mail', 'local', 'conversation', $1, 6
          WHERE NOT EXISTS (SELECT 1 FROM core.ai_jobs WHERE kind = 'classify_mail' AND subject_type = 'conversation' AND subject_id = $1)`,
        [id],
      );
      n += r.rowCount ?? 0;
    }
  });
  return n;
}

export type ReplyDraftJob = { status: "queued" | "claimed" | "done" | "failed"; error: string | null; at: Date };

/** 会話の下書きの仕事の様子（いちばん新しいもの） */
export async function replyDraftJob(conversationId: number): Promise<ReplyDraftJob | null> {
  const [r] = await query<{ status: ReplyDraftJob["status"]; error: string | null; created_at: Date }>(
    `SELECT status, error, created_at FROM core.ai_jobs WHERE kind = 'draft_reply' AND subject_type = 'conversation' AND subject_id = $1
      ORDER BY id DESC LIMIT 1`,
    [conversationId],
  );
  return r ? { status: r.status, error: r.error, at: r.created_at } : null;
}
