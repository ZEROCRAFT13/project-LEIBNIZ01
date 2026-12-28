#!/usr/bin/env node
// 開発用データベースの操作（Windows / Mac / Linux 共通）
//
//   npm run db:up     … Docker で PostgreSQL を起動する
//   npm run db:reset  … 開発用DB（zerobit）を作り直し、マイグレーションを流す（データは空）
//   npm run db:seed   … db:reset のあと、ダミーデータ（db/seeds/）を入れる
//   npm run db:test   … テスト用DB（zerobit_test）を作り直し、マイグレーションとDBのテストを流す
//   npm run test      … 画面側のテスト。アプリ用のテストDB（zerobit_apptest）を作り直してから流す
//                       （DB を使うテストは、ファイルごとにその写しを使う。app/src/test/file-db.ts）
//   npm run test:screens … 主な画面を本物の Chrome で開くテスト。先に npm run build が要る（app/src/test/screens/）
//   npm run db:psql   … 開発用DBに psql でつなぐ
//
// db:reset / db:seed は、アプリが使う接続先を app/.env.local の DATABASE_URL に書き込む。
// アプリは個人情報を読めない DB ロール zb_app で接続する（CLAUDE.md ルール2）。
//
// 既定では Docker のコンテナ（docker-compose.yml の db）の中の psql を使う。
// Docker を使わず手元の psql を使うときは ZB_DB_MODE=local を付ける
// （接続先は PGHOST / PGPORT / PGUSER / PGPASSWORD で指定）。

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));

const mode = process.env.ZB_DB_MODE === 'local' ? 'local' : 'docker';
const DEV_DB = 'zerobit';
const TEST_DB = 'zerobit_test';
const APP_TEST_DB = 'zerobit_apptest';
const MIGRATE_TEST_DB = 'zerobit_migratetest';
// 開発用だけで使う zb_app のパスワード。自分のパソコンの中でしか使わない
const APP_PASSWORD = process.env.ZB_APP_PASSWORD || 'zb-app-local-only';
// 開発用だけで使う zb_backup（バックアップ用・読むだけ）のパスワード。バックアップのテストで使う
const BACKUP_PASSWORD = 'zb-backup-local-only';
// 開発用だけで使う zb_pii（個人情報の窓口）のパスワード
const PII_PASSWORD = 'zb-pii-local-only';
// 同じ名前のテストのファイル（db/tests/）がなくてよいマイグレーション。ここにないものは、ないと npm run db:test が失敗する
const MIGRATIONS_WITHOUT_TEST = [
  '0002_roles.sql', // 確認は 0001_init.sql の中にある
  '0003_tokyo_dates.sql', // 確認は 0001_init.sql の中にある
  '0052_internal_part_reviewed.sql', // 確認はない（列を1つ足すだけ）
  '0096_camera_shots.sql', // 作った表は 0097 で消した
];

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function run(cmd, args, { capture = false, env, cwd = root } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    env: env ?? process.env,
    shell: process.platform === 'win32' && cmd === 'npx',
  });
  if (r.error) {
    if (r.error.code === 'ENOENT') {
      fail(cmd === 'docker'
        ? 'docker が見つかりません。Docker Desktop を起動してから、もう一度実行してください。'
        : `${cmd} が見つかりません。`);
    }
    fail(r.error.message);
  }
  return r;
}

// PostgreSQL のツール（psql, createdb, dropdb）を管理者（postgres）で実行する
function pg(tool, args, opts) {
  if (mode === 'docker') {
    return run('docker', ['compose', 'exec', '-T', 'db', tool, '-U', 'postgres', ...args], opts);
  }
  return run(tool, args, opts);
}

// SQLファイルの場所（Docker ではコンテナに /db として見せている）
function sqlPath(file) {
  if (mode === 'docker') {
    return '/db/' + relative(join(root, 'db'), file).split(sep).join('/');
  }
  return file;
}

function sqlFiles(subdir) {
  const dir = join(root, 'db', subdir);
  if (!existsSync(dir)) return [];
  const pattern = subdir === 'migrations' ? /^\d{4}_.+\.sql$/ : /\.sql$/;
  return readdirSync(dir).filter((f) => pattern.test(f)).sort().map((f) => join(dir, f));
}

// マイグレーションとテストのファイルが、名前で1対1にそろっているか（ファイルが抜けても、気づかずに成功にしないため）
function checkTestFiles() {
  const names = (subdir) => sqlFiles(subdir).map((f) => f.split(sep).pop());
  const migrations = names('migrations');
  const tests = names('tests');
  const missing = migrations.filter((f) => !tests.includes(f) && !MIGRATIONS_WITHOUT_TEST.includes(f));
  const extra = tests.filter((f) => !migrations.includes(f));
  if (missing.length) console.error(`  ✗ テストのファイルがないマイグレーション: ${missing.join(', ')}`);
  if (extra.length) console.error(`  ✗ マイグレーションのないテストのファイル: ${extra.join(', ')}`);
  if (missing.length || extra.length) fail('db/tests と db/migrations のファイルがそろっていません。テストのファイルは、マイグレーションと同じ名前にします。');
}

function psqlFile(db, file, { quiet = false } = {}) {
  const name = relative(root, file);
  console.log(`→ ${name}`);
  // quiet: SELECT の結果表は出さない（エラーと注意は出る）
  const r = pg('psql', ['-d', db, '-v', 'ON_ERROR_STOP=1', '-q', ...(quiet ? ['-o', '/dev/null'] : []),
                        '-f', sqlPath(file)]);
  if (r.status !== 0) fail(`${name} でエラーになりました。`);
}

function psqlCommand(db, sql) {
  const r = pg('psql', ['-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], { capture: true });
  if (r.status !== 0) fail(`SQLの実行に失敗しました: ${r.stderr}`);
}

function recreate(db) {
  let r = pg('dropdb', ['--if-exists', '--force', db]);
  if (r.status !== 0) fail(`${db} を削除できませんでした。`);
  r = pg('createdb', [db]);
  if (r.status !== 0) fail(`${db} を作成できませんでした。`);
}

// 前の npm test を途中で止めたときに残った、テストファイルごとの写し（zerobit_apptest_…）を消す
function dropFileCopies() {
  const r = pg('psql', ['-d', 'postgres', '-Atc', `SELECT datname FROM pg_database WHERE starts_with(datname, '${APP_TEST_DB}_')`], { capture: true });
  if (r.status !== 0) fail(`テスト用DBの一覧を読めませんでした: ${r.stderr}`);
  const names = r.stdout.split(/\r?\n/).filter(Boolean);
  for (const name of names) {
    if (pg('dropdb', ['--if-exists', '--force', name]).status !== 0) fail(`${name} を削除できませんでした。`);
  }
  if (names.length) console.log(`→ 前に途中で止まったテストのDBを ${names.length}件消しました`);
}

// 画面に中身を出すためだけのダミーデータ。npm test には入れない（広告のテストは、広告のデータが空のところから数えている）
const SCREEN_SEEDS = ['0007_dev_ads.sql'];

// DBを作り直し、マイグレーション（と必要ならダミーデータ）を流して、zb_app で入れるようにする
//   seed: 'all' … ぜんぶ（npm run db:seed・test:screens）／ 'base' … SCREEN_SEEDS を除く（npm test）／ null … 入れない
function prepare(db, { seed }) {
  recreate(db);
  for (const f of sqlFiles('migrations')) psqlFile(db, f);
  recordMigrations(db);
  if (seed) for (const f of sqlFiles('seeds')) if (seed === 'all' || !SCREEN_SEEDS.includes(basename(f))) psqlFile(db, f, { quiet: true });
  const quoted = APP_PASSWORD.replaceAll("'", "''");
  psqlCommand(db, `ALTER ROLE zb_app PASSWORD '${quoted}'`);
  psqlCommand(db, `ALTER ROLE zb_backup WITH LOGIN PASSWORD '${BACKUP_PASSWORD}'`);
  psqlCommand(db, `ALTER ROLE zb_pii WITH LOGIN PASSWORD '${PII_PASSWORD}'`);
}

// 流したマイグレーションを記録する（本番と同じ public.schema_migrations。npm run db:migrate がこれを見て続きから流す）
function recordMigrations(db) {
  const rows = sqlFiles('migrations').map((f) => {
    const name = f.split(sep).pop();
    const sha = createHash('sha256').update(readFileSync(f)).digest('hex');
    return `('${name}', '${sha}')`;
  });
  psqlCommand(db, `CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO public.schema_migrations (filename, sha256) VALUES ${rows.join(', ')}`);
}

// 管理者（postgres）で接続する文字列（npm run db:migrate と、テストのDBの複製用）
function adminUrl(db) {
  if (mode === 'local') {
    const user = encodeURIComponent(process.env.PGUSER || 'postgres');
    const pass = process.env.PGPASSWORD ? `:${encodeURIComponent(process.env.PGPASSWORD)}` : '';
    if (process.env.PGHOST?.startsWith('/')) return `postgres://${user}${pass}@localhost/${db}?host=${encodeURIComponent(process.env.PGHOST)}`;
    return `postgres://${user}${pass}@${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || '5432'}/${db}`;
  }
  return `postgres://postgres:${encodeURIComponent(process.env.POSTGRES_PASSWORD ?? '')}@localhost:5432/${db}`;
}

function runMigrator(db) {
  return run('node', [join(root, 'app', 'scripts', 'migrate.mjs')], {
    env: { ...process.env, DATABASE_URL_ADMIN: adminUrl(db), ZB_APP_PASSWORD: APP_PASSWORD, ZB_BACKUP_PASSWORD: BACKUP_PASSWORD, ZB_PII_PASSWORD: PII_PASSWORD },
    capture: true,
  });
}

// アプリ（zb_app）がつなぐ接続文字列。role を変えると、ほかのロール（zb_backup）の接続文字列
function appUrl(db, role = 'zb_app', password = APP_PASSWORD) {
  const user = `${role}:${encodeURIComponent(password)}`;
  if (mode === 'local' && process.env.PGHOST?.startsWith('/')) {
    return `postgres://${user}@localhost/${db}?host=${encodeURIComponent(process.env.PGHOST)}`;
  }
  const host = mode === 'local' ? (process.env.PGHOST || 'localhost') : 'localhost';
  const port = mode === 'local' ? (process.env.PGPORT || '5432') : '5432';
  return `postgres://${user}@${host}:${port}/${db}`;
}

// app/.env.local の DATABASE_URL を書き換える（ほかの行は残す）。ZB_DEV_LOGIN がなければ足す
function writeAppEnv(db) {
  const file = join(root, 'app', '.env.local');
  const line = `DATABASE_URL=${appUrl(db)}`;
  const piiLine = `DATABASE_URL_PII=${appUrl(db, 'zb_pii', PII_PASSWORD)}`;
  const lines = existsSync(file)
    ? readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('DATABASE_URL=') && !l.startsWith('DATABASE_URL_PII='))
    : ['# 開発用。npm run db:reset / db:seed が DATABASE_URL を書き換える（git に入らない）'];
  // 開発用ログイン（Google の設定なしで画面を確かめる）。止めたいときは ZB_DEV_LOGIN=0 に書き換える
  if (!lines.some((l) => l.startsWith('ZB_DEV_LOGIN='))) lines.push('ZB_DEV_LOGIN=1');
  // 書類の保存先と、共有の取り込みフォルダ（開発中はこのPCのフォルダ。どちらも git に入らない）
  if (!lines.some((l) => l.startsWith('ZB_STORAGE_DIR='))) lines.push(`ZB_STORAGE_DIR=${join(root, '.zerobit', 'documents')}`);
  if (!lines.some((l) => l.startsWith('ZB_INBOX_DIR='))) lines.push(`ZB_INBOX_DIR=${join(root, 'inbox')}`);
  mkdirSync(join(root, 'inbox'), { recursive: true });
  // 個人情報（ダミーだけ）を暗号化する鍵。このPCの中だけで使う。一度作ったら変えない（変えると前のダミーが読めなくなる）
  if (!lines.some((l) => l.startsWith('PII_ENC_KEY='))) lines.push(`PII_ENC_KEY=${randomBytes(32).toString('base64')}`);
  if (!lines.some((l) => l.startsWith('PII_HASH_KEY='))) lines.push(`PII_HASH_KEY=${randomBytes(32).toString('base64')}`);
  writeFileSync(file, [...lines, line, piiLine, ''].join('\n'));
  console.log(`→ app/.env.local の DATABASE_URL を ${db} に向けました`);
}

// アプリ用のテストDBを作り直して、vitest を流す
function runVitest(args, { seed }) {
  dropFileCopies();
  prepare(APP_TEST_DB, { seed });
  console.log('→ app のテスト（vitest）');
  const r = run('npx', ['vitest', 'run', ...args], {
    cwd: join(root, 'app'),
    env: { ...process.env, DATABASE_URL: appUrl(APP_TEST_DB), DATABASE_URL_BACKUP: appUrl(APP_TEST_DB, 'zb_backup', BACKUP_PASSWORD),
           DATABASE_URL_PII: appUrl(APP_TEST_DB, 'zb_pii', PII_PASSWORD),
           // ファイルごとの写しを作る・消すときだけ使う
           ZB_TEST_ADMIN_URL: adminUrl('postgres'),
           // テスト用の鍵（ダミーのデータにだけ使う）
           PII_ENC_KEY: Buffer.alloc(32, 11).toString('base64'), PII_HASH_KEY: Buffer.alloc(32, 22).toString('base64') },
  });
  process.exit(r.status ?? 1);
}

// 画面のテストで動かす、ビルドしたアプリを用意する。ビルドがない・古いときは、飛ばさずに失敗にする
function prepareBuiltApp() {
  const app = join(root, 'app');
  const built = join(app, '.next', 'standalone', 'server.js');
  if (!existsSync(built)) fail('ビルドしたアプリがありません。先に npm run build を流してください。');
  // テストのファイルは、ビルドに入らないので見ない
  const newer = ['src', 'public', 'next.config.ts', 'package-lock.json']
    .flatMap((name) => (statSync(join(app, name)).isDirectory() ? readdirSync(join(app, name), { recursive: true }).map((f) => join(app, name, f)) : [join(app, name)]))
    .find((f) => !/\.test\.ts$|[\\/]src[\\/]test([\\/]|$)/.test(f) && statSync(f).isFile() && statSync(f).mtimeMs > statSync(built).mtimeMs);
  if (newer) fail(`ビルドのあとに ${relative(root, newer)} が変わっています。もう一度 npm run build を流してください。`);
  // Dockerfile と同じく、画面の部品（JavaScript・CSS・画像）を隣に置く
  cpSync(join(app, '.next', 'static'), join(app, '.next', 'standalone', '.next', 'static'), { recursive: true });
  cpSync(join(app, 'public'), join(app, '.next', 'standalone', 'public'), { recursive: true });
}

const command = process.argv[2];

switch (command) {
  case 'up': {
    const r = run('docker', ['compose', 'up', '-d', '--wait']);
    if (r.status !== 0) fail('PostgreSQL を起動できませんでした。.env があるか、Docker Desktop が起動しているか確認してください。');
    console.log('\n✓ PostgreSQL が起動しました（localhost:5432）');
    break;
  }
  case 'reset':
  case 'seed': {
    prepare(DEV_DB, { seed: command === 'seed' ? 'all' : null });
    writeAppEnv(DEV_DB);
    console.log(`\n✓ ${DEV_DB} を作り直しました${command === 'seed' ? '（ダミーデータ入り）' : ''}`);
    break;
  }
  case 'test': {
    checkTestFiles();
    prepare(TEST_DB, { seed: null });
    // 1回の psql（1つの接続）に、番号順に全部渡す。共通の関数（pg_temp）と設定は 0001_init.sql で作り、その接続の中でしか生きない
    const tests = sqlFiles('tests');
    console.log(`→ db/tests（${tests.length}ファイル）`);
    const r = pg('psql', ['-d', TEST_DB, '-v', 'ON_ERROR_STOP=1', '-q',
                          ...tests.flatMap((f) => ['-f', sqlPath(f)]), '-c', '\\echo ALL TESTS PASSED'], { capture: true });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const passed = (out.match(/NOTICE:\s+OK/g) ?? []).length;
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/(NOTICE|ERROR):\s+(.*)$/);
      const at = line.match(/([^/\\]+\.sql:\d+): /)?.[1]; // 落ちた所（ファイル名:行）
      if (m) console.log(m[1] === 'ERROR' ? `  ✗ ${at ? `${at} ` : ''}${m[2]}` : `  ・${m[2]}`);
    }
    if (r.status !== 0 || !out.includes('ALL TESTS PASSED')) {
      fail(`テストが失敗しました（${passed}項目まで通過）。上の ✗ の行を確認してください。`);
    }
    // 本番と同じ「続きから流す」仕組みでも、空のDBに全部流せることと、2回目は何もしないことを確かめる
    console.log('→ app/scripts/migrate.mjs（本番で使うマイグレーションの流し方）');
    recreate(MIGRATE_TEST_DB);
    const first = runMigrator(MIGRATE_TEST_DB);
    const second = runMigrator(MIGRATE_TEST_DB);
    const total = sqlFiles('migrations').length;
    if (first.status !== 0 || !first.stdout.includes(`${total}件を流しました`) || second.status !== 0 || !second.stdout.includes('0件を流しました')) {
      console.log(first.stdout, first.stderr, second.stdout, second.stderr);
      fail('本番用のマイグレーションの流し方が失敗しました。');
    }
    console.log(`  ・OK: 空のDBに ${total}件を流せて、2回目は何もしない`);
    console.log(`\n✓ ALL TESTS PASSED（${passed + 1}項目）`);
    break;
  }
  case 'migrate': {
    // 開発用DB（zerobit）に、まだ流していないマイグレーションだけを流す（データは残す）
    const r = runMigrator(DEV_DB);
    process.stdout.write(r.stdout ?? '');
    process.stderr.write(r.stderr ?? '');
    process.exit(r.status ?? 1);
  }
  case 'app-test':
    runVitest([], { seed: 'base' });
    break;
  case 'screen-test':
    prepareBuiltApp();
    runVitest(['--config', 'vitest.screens.config.mts'], { seed: 'all' });
    break;
  case 'psql': {
    const r = pg('psql', ['-d', DEV_DB]);
    process.exit(r.status ?? 0);
  }
  default:
    console.log('使い方: node scripts/db.mjs up | reset | seed | migrate | test | app-test | screen-test | psql');
    process.exit(command ? 1 : 0);
}
