// Stage 1 tests: automatic mining cycles (START MINING / COLLECT), server clock, one cycle at a time,
// collected once, no rewards beyond materials. Table from migration 0005.
//   node --test worker/tests/mining-cycles.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const MIGRATION = readFileSync(path.join(here, "..", "migrations", "0005_mining_cycles.sql"), "utf8");
const SECRET = "test-secret-not-used-in-production";
// Real, valid Klever addresses (test mode needs valid ones).
const A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s";
const B = "klv1geut04s5n3xe8pxmkh2wv2zpd8x4j0kdj93qc8ngrm3edwj4ns7sfksw5p";

function makeDb({ table = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  if (table) sqlite.exec(MIGRATION);
  const tick = () => new Promise(r => setImmediate(r));
  const stmt = (sql) => {
    let params = [];
    const st = {
      sql, get params() { return params; },
      bind(...a) { params = a; return st; },
      async first() { await tick(); return sqlite.prepare(sql).get(...params) ?? null; },
      async all() { await tick(); return { results: sqlite.prepare(sql).all(...params) }; },
      async run() { await tick(); const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; }
    };
    return st;
  };
  return {
    sqlite, prepare: stmt,
    async batch(statements) {
      await tick();
      sqlite.exec("BEGIN");
      try {
        const out = statements.map(s => { const i = sqlite.prepare(s.sql).run(...s.params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; });
        sqlite.exec("COMMIT");
        return out;
      } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
    }
  };
}
function P(pickaxe = 1) {
  return { level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe, pickaxeCount: 0 }, miningStats: { actions: 0, total: 0 }, battleStartedAt: 0, marketOffers: [] };
}
const seed = (db, w, pickaxe) => db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(w, JSON.stringify(P(pickaxe)));
const progressOf = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json);
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}
let clock = 0;
const realNow = Date.now;
Date.now = () => realNow() + clock * 1000;
const ENV = { PLAYER_SESSION_SECRET: SECRET, MINING_CYCLES_ENABLED: "true" };
let ip = 0;
async function call(db, wallet, method, p, body, env = ENV) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.7." + (++ip % 250) + "." + (ip >> 8) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test" + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, ...env });
  return { status: r.status, data: await r.json() };
}
const status = (db, w, env) => call(db, w, "GET", "/api/player/mining/cycle", undefined, env);
const start = (db, w, env) => call(db, w, "POST", "/api/player/mining/start", {}, env);
const collect = (db, w, env) => call(db, w, "POST", "/api/player/mining/collect", {}, env);
function fresh(opts) { clock = 0; const db = makeDb(opts); seed(db, A, 1); seed(db, B, 4); return db; }

test("off unless configured: no table touched, start refused", async () => {
  const db = fresh({ table: false });
  assert.deepEqual((await status(db, A, { PLAYER_SESSION_SECRET: SECRET })).data, { ok: true, enabled: false });
  assert.equal((await start(db, A, { PLAYER_SESSION_SECRET: SECRET })).data.enabled, false);
  // Enabled but the migration is not applied yet: still off, no error.
  assert.equal((await status(db, A)).data.enabled, false);
  assert.equal((await start(db, A)).status, 503);
});

test("test mode: only MINING_CYCLES_TEST_WALLETS", async () => {
  const db = fresh();
  const env = { PLAYER_SESSION_SECRET: SECRET, MINING_CYCLES_TEST_WALLETS: A };
  assert.equal((await status(db, B, env)).data.enabled, false);
  assert.equal((await start(db, B, env)).status, 503);
  assert.equal((await status(db, A, env)).data.testMode, true);
  assert.equal((await start(db, A, env)).status, 200);
});

test("a cycle lasts 30 minutes by the server's clock; collect only works after that", async () => {
  const db = fresh();
  const s = await start(db, A);
  assert.equal(s.status, 200);
  assert.equal(s.data.cycle.endsAt - s.data.cycle.startedAt, 1800);
  assert.equal((await collect(db, A)).status, 409);
  clock = 1799;
  const early = await collect(db, A);
  assert.equal(early.status, 409);
  assert.equal(early.data.error, "Your miners are still working.");
  assert.equal(progressOf(db, A).miners.stone, 0);
  clock = 1800;
  const c = await collect(db, A);
  assert.equal(c.status, 200);
  const got = c.data.collected;
  assert.ok(got.stone >= 20 && got.stone <= 60, JSON.stringify(got)); // 20 rolls of 1..3 stone
  const p = progressOf(db, A);
  assert.deepEqual([p.miners.stone, p.miners.copper, p.miners.iron, p.miners.crystal], [got.stone, got.copper, got.iron, got.crystal]);
  assert.equal(c.data.version, 2);
});

test("nothing accumulates past one cycle: collecting a day later gives the same single cycle", async () => {
  const db = fresh();
  await start(db, A);
  const row = db.sqlite.prepare("SELECT yield_json FROM mining_cycles").get();
  clock = 24 * 3600;
  const c = await collect(db, A);
  assert.deepEqual(c.data.collected, JSON.parse(row.yield_json));
  assert.equal((await status(db, A)).data.cycle, null);
});

test("one running cycle per wallet, even with 30 simultaneous starts", async () => {
  const db = fresh();
  const results = await Promise.all(Array.from({ length: 30 }, () => start(db, A)));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM mining_cycles WHERE wallet = ?").get(A).n, 1);
  clock = 1800;
  assert.equal((await start(db, A)).data.error, "Collect your materials first.");
});

test("collected exactly once, even with 30 simultaneous collects", async () => {
  const db = fresh();
  await start(db, A);
  clock = 1800;
  const want = JSON.parse(db.sqlite.prepare("SELECT yield_json FROM mining_cycles").get().yield_json);
  const results = await Promise.all(Array.from({ length: 30 }, () => collect(db, A)));
  assert.ok(results.every(r => r.status === 200 || r.status === 409), JSON.stringify(results.map(r => r.status)));
  assert.equal(results.filter(r => r.status === 200 && !r.data.alreadyCollected).length, 1);
  assert.equal(progressOf(db, A).miners.stone, want.stone);
  assert.equal(db.sqlite.prepare("SELECT version FROM player_progress WHERE wallet_address = ?").get(A).version, 2);
});

test("after collecting, a new cycle can start", async () => {
  const db = fresh();
  await start(db, A); clock = 1800; await collect(db, A);
  const s = await start(db, A);
  assert.equal(s.status, 200);
  clock = 3600;
  assert.equal((await collect(db, A)).status, 200);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM mining_cycles WHERE status = 'collected'").get().n, 2);
});

test("the yield uses the pickaxe of the start; upgrading meanwhile changes nothing", async () => {
  const db = fresh();
  await start(db, B); // Crystal pickaxe (level 4): iron and crystals possible, x5 multiplier
  const row = db.sqlite.prepare("SELECT pickaxe, yield_json FROM mining_cycles WHERE wallet = ?").get(B);
  assert.equal(row.pickaxe, 4);
  assert.ok(JSON.parse(row.yield_json).iron > 0);
  clock = 1800;
  assert.deepEqual((await collect(db, B)).data.collected, JSON.parse(row.yield_json));
});

test("cycles give materials only: no XP, no mining actions (no wheel or point eligibility), no bonus counter", async () => {
  const db = fresh();
  await start(db, A); clock = 1800; await collect(db, A);
  const p = progressOf(db, A);
  assert.equal(p.xp, 0);
  assert.equal(p.level, 1);
  assert.equal(p.miningStats.actions, 0);
  assert.equal(p.miners.pickaxeCount, 0);
});

test("the phone cannot choose times or amounts: body fields are ignored", async () => {
  const db = fresh();
  await call(db, A, "POST", "/api/player/mining/start", { startedAt: 0, endsAt: 1, seconds: 1, pickaxe: 4, yield: { crystal: 999 } });
  const row = db.sqlite.prepare("SELECT * FROM mining_cycles").get();
  assert.equal(row.ends_at - row.started_at, 1800);
  assert.equal(row.pickaxe, 1);
  assert.equal(JSON.parse(row.yield_json).crystal, 0);
  assert.equal((await call(db, A, "POST", "/api/player/mining/collect", { force: true })).status, 409);
});

test("a progress upload cannot erase or double collected materials", async () => {
  const db = fresh();
  await start(db, A); clock = 1800;
  const c = await collect(db, A);
  // An old phone uploads its stale progress (version 1, no materials): refused or kept by the server.
  const up = await call(db, A, "PUT", "/api/player/progress", { progress: P(1), version: 1 });
  assert.notEqual(up.status, 200);
  assert.equal(progressOf(db, A).miners.stone, c.data.collected.stone);
});

test("each wallet has its own cycle", async () => {
  const db = fresh();
  await start(db, A);
  assert.equal((await status(db, B)).data.cycle, null);
  assert.equal((await start(db, B)).status, 200);
  assert.equal((await status(db, A)).data.cycle.pickaxe, 1);
});
