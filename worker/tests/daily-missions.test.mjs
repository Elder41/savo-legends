// Stage 2 tests: daily active-mining counter and limit, mining XP, and daily missions (server-defined,
// game rewards only, claimed once a day). Tables from migrations 0004, 0005 and 0006.
//   node --test worker/tests/daily-missions.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const mig = n => readFileSync(path.join(here, "..", "migrations", n), "utf8");
const SECRET = "test-secret-not-used-in-production";
const A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s";
const B = "klv1geut04s5n3xe8pxmkh2wv2zpd8x4j0kdj93qc8ngrm3edwj4ns7sfksw5p";

function makeDb({ missions = true, cycles = false, wheel = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  if (missions) sqlite.exec(mig("0006_daily_missions.sql"));
  if (cycles) sqlite.exec(mig("0005_mining_cycles.sql"));
  if (wheel) sqlite.exec(mig("0004_lucky_wheel.sql"));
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
function P() {
  return { level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, pickaxeCount: 0 }, miningStats: { actions: 100, total: 0 }, battleStartedAt: 0, marketOffers: [] };
}
const seed = (db, w) => db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(w, JSON.stringify(P()));
const progressOf = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json);
const versionOf = (db, w) => db.sqlite.prepare("SELECT version FROM player_progress WHERE wallet_address = ?").get(w).version;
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
const ON = { PLAYER_SESSION_SECRET: SECRET, DAILY_MISSIONS_ENABLED: "true" };
let ip = 0;
async function call(db, wallet, method, p, body, env = ON) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.8." + (++ip % 250) + "." + (ip >> 8) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test" + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, ...env });
  return { status: r.status, data: await r.json() };
}
const list = (db, w, env) => call(db, w, "GET", "/api/player/missions", undefined, env);
const claim = (db, w, mission, env) => call(db, w, "POST", "/api/player/missions/claim", { mission }, env);
const mine = (db, w, env) => call(db, w, "POST", "/api/player/mine", {}, env);
async function mineN(db, w, n, env) { let r; for (let i = 0; i < n; i++) r = await mine(db, w, env); return r; }
function fresh(opts) { clock = 0; const db = makeDb(opts); seed(db, A); seed(db, B); return db; }

test("off by default: missions closed, no XP from mining, no limit", async () => {
  const db = fresh({ missions: false });
  const env = { PLAYER_SESSION_SECRET: SECRET };
  assert.deepEqual((await list(db, A, env)).data, { ok: true, enabled: false });
  const r = await mineN(db, A, 30, env);
  assert.equal(r.status, 200);
  assert.equal(progressOf(db, A).xp, 0);
  assert.equal(r.data.daily.actions, 30);            // the counter is kept, but gives nothing while off
  assert.equal(r.data.daily.xpCap, 0);
  // Enabled but migration 0006 missing: still closed, no error.
  assert.equal((await list(db, A)).data.enabled, false);
  assert.equal((await claim(db, A, "mine_20")).status, 503);
});

test("test mode: only DAILY_MISSIONS_TEST_WALLETS get missions and mining XP", async () => {
  const db = fresh();
  const env = { PLAYER_SESSION_SECRET: SECRET, DAILY_MISSIONS_TEST_WALLETS: A };
  assert.equal((await list(db, B, env)).data.enabled, false);
  assert.equal((await list(db, A, env)).data.testMode, true);
  await mineN(db, A, 10, env); await mineN(db, B, 10, env);
  assert.equal(progressOf(db, A).xp, 1);
  assert.equal(progressOf(db, B).xp, 0);
});

test("mining XP: +1 every 10 actions, at most 50 a day, levels up at 100", async () => {
  const db = fresh();
  const env = { ...ON, STAGE2_XP_EVERY: "1", STAGE2_XP_DAILY_CAP: "3" };
  await mineN(db, A, 5, env);
  assert.equal(progressOf(db, A).xp, 3);
  assert.equal(progressOf(db, A).daily.mineXp, 3);
  const p = progressOf(db, A); p.xp = 99;
  db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), A);
  clock = 86400; // next UTC day: the daily XP cap resets
  const r = await mine(db, A, env);
  assert.equal(r.data.daily.xpGained, 1);
  assert.equal(r.data.level, 2);
  assert.equal(r.data.xp, 0);
  // Defaults: every 10 actions, cap 50.
  await mineN(db, B, 25);
  assert.equal(progressOf(db, B).xp, 2);
});

test("daily active-mining limit: refused after the limit, open again the next day", async () => {
  const db = fresh();
  const env = { ...ON, ACTIVE_MINING_DAILY_LIMIT: "5" };
  await mineN(db, A, 5, env);
  const stone = progressOf(db, A).miners.stone;
  const r = await mine(db, A, env);
  assert.equal(r.status, 429);
  assert.equal(r.data.limitReached, true);
  assert.equal(progressOf(db, A).miners.stone, stone);
  clock = 86400;
  assert.equal((await mine(db, A, env)).status, 200);
});

test("a progress upload cannot change today's counters or XP", async () => {
  const db = fresh();
  await mineN(db, A, 20);
  const p = progressOf(db, A);
  const fake = { ...p, xp: 99, daily: { day: p.daily.day, mineActions: 9999, mineXp: 0 } };
  const up = await call(db, A, "PUT", "/api/player/progress", { progress: fake, baseVersion: versionOf(db, A) });
  assert.equal(up.status, 200);
  const after = progressOf(db, A);
  assert.equal(after.daily.mineActions, 20);
  assert.equal(after.xp, p.xp);
});

test("missions: mining missions visible; cycle and wheel missions only when those features are on", async () => {
  const db = fresh();
  assert.deepEqual((await list(db, A)).data.missions.map(m => m.key), ["mine_20", "mine_100"]);
  const db2 = fresh({ cycles: true, wheel: true });
  const env = { ...ON, MINING_CYCLES_ENABLED: "true", WHEEL_ENABLED: "true" };
  assert.deepEqual((await list(db2, A, env)).data.missions.map(m => m.key), ["mine_20", "mine_100", "cycle_1", "wheel_1"]);
});

test("claim only when complete, once a day, with the reward in the same write", async () => {
  const db = fresh();
  assert.equal((await claim(db, A, "mine_20")).status, 409);
  await mineN(db, A, 19);
  assert.equal((await claim(db, A, "mine_20")).data.error, "This mission is not complete yet.");
  await mine(db, A);
  const before = progressOf(db, A).miners.crystal;
  const c = await claim(db, A, "mine_20");
  assert.equal(c.status, 200);
  assert.equal(progressOf(db, A).miners.crystal, before + 5);
  const again = await claim(db, A, "mine_20");
  assert.equal(again.status, 409);
  assert.equal(again.data.alreadyClaimed, true);
  const l = (await list(db, A)).data.missions.find(m => m.key === "mine_20");
  assert.equal(l.claimed, true);
  assert.equal((await claim(db, A, "unknown")).status, 404);
  // Next day: new missions, can be claimed again after mining again.
  clock = 86400;
  assert.equal((await list(db, A)).data.missions.find(m => m.key === "mine_20").progress, 0);
});

test("30 simultaneous claims of the same mission pay once", async () => {
  const db = fresh();
  await mineN(db, A, 20);
  const before = progressOf(db, A).miners.crystal;
  const results = await Promise.all(Array.from({ length: 30 }, () => claim(db, A, "mine_20")));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.equal(progressOf(db, A).miners.crystal, before + 5);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM daily_mission_claims").get().n, 1);
});

test("the cycle mission counts collected cycles; the wheel mission counts today's spin", async () => {
  const db = fresh({ cycles: true, wheel: true });
  const env = { ...ON, MINING_CYCLES_ENABLED: "true", WHEEL_ENABLED: "true" };
  await call(db, A, "POST", "/api/player/mining/start", {}, env);
  assert.equal((await claim(db, A, "cycle_1", env)).status, 409);
  clock = 1800;
  await call(db, A, "POST", "/api/player/mining/collect", {}, env);
  const stone = progressOf(db, A).miners.stone;
  assert.equal((await claim(db, A, "cycle_1", env)).status, 200);
  assert.equal(progressOf(db, A).miners.stone, stone + 25);
  assert.equal((await claim(db, A, "wheel_1", env)).status, 409);
  assert.equal((await call(db, A, "POST", "/api/player/wheel/spin", {}, env)).status, 200);
  assert.equal((await claim(db, A, "wheel_1", env)).status, 200);
});

test("the phone cannot claim for another wallet or choose the reward", async () => {
  const db = fresh();
  await mineN(db, A, 20);
  const r = await call(db, B, "POST", "/api/player/missions/claim", { mission: "mine_20", wallet: A, reward: { crystal: 999 } });
  assert.equal(r.status, 409); // B has not mined
  const ok = await call(db, A, "POST", "/api/player/missions/claim", { mission: "mine_20", reward: { crystal: 999 } });
  assert.deepEqual(ok.data.result.reward, { crystal: 5 });
});
