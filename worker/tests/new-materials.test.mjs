// Stage 2 materials: Purple Crystals, Gold Ore, Rare Gems. Server-only, by pickaxe level, off by default,
// never erased or invented by a progress upload.
//   node --test worker/tests/new-materials.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
const A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s";
const B = "klv1geut04s5n3xe8pxmkh2wv2zpd8x4j0kdj93qc8ngrm3edwj4ns7sfksw5p";
function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  sqlite.exec(readFileSync(path.join(here, "..", "migrations", "0005_mining_cycles.sql"), "utf8"));
  const tick = () => new Promise(r => setImmediate(r));
  const stmt = (sql) => { let params = []; const st = { sql, get params() { return params; }, bind(...a) { params = a; return st; },
    async first() { await tick(); return sqlite.prepare(sql).get(...params) ?? null; },
    async all() { await tick(); return { results: sqlite.prepare(sql).all(...params) }; },
    async run() { await tick(); const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; } }; return st; };
  return { sqlite, prepare: stmt, async batch(statements) { await tick(); sqlite.exec("BEGIN"); try { const out = statements.map(s => { const i = sqlite.prepare(s.sql).run(...s.params); return { meta: { changes: Number(i.changes) } }; }); sqlite.exec("COMMIT"); return out; } catch (e) { sqlite.exec("ROLLBACK"); throw e; } } };
}
function P(pickaxe, extra = {}) {
  return { level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe, pickaxeCount: 0, ...extra }, miningStats: { actions: 0, total: 0 }, battleStartedAt: 0, marketOffers: [] };
}
const seed = (db, w, pickaxe, extra) => db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(w, JSON.stringify(P(pickaxe, extra)));
const minersOf = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json).miners;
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
let ip = 0;
async function call(db, w, method, p, body, env) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.6." + (++ip % 250) + "." + (ip >> 8), Authorization: "Bearer " + await token(w) };
  const r = await worker.fetch(new Request("https://w.test" + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, PLAYER_SESSION_SECRET: SECRET, ...env });
  return { status: r.status, data: await r.json() };
}
const ON = { NEW_MATERIALS_ENABLED: "true" };
async function mineN(db, w, n, env) { for (let i = 0; i < n; i++) await call(db, w, "POST", "/api/player/mine", {}, env); }
const special = m => m.purple + m.gold + m.gem;

test("off by default: no new materials, whatever the pickaxe", async () => {
  clock = 0; const db = makeDb(); seed(db, A, 4);
  await mineN(db, A, 120, {});
  assert.equal(special(minersOf(db, A)), 0);
});

test("Gold and Diamond pickaxes find Purple Crystals and Gold Ore; only Diamond finds Rare Gems", async () => {
  clock = 0; const db = makeDb(); seed(db, A, 4); seed(db, B, 2);
  await mineN(db, A, 300, ON);
  await mineN(db, B, 300, ON);
  const a = minersOf(db, A), b = minersOf(db, B);
  assert.ok(a.purple > 20 && a.gold > 15, JSON.stringify(a));
  assert.equal(special(b), 0, "Silver pickaxe finds none");
  const db2 = makeDb(); seed(db2, A, 3);
  await mineN(db2, A, 300, ON);
  assert.equal(minersOf(db2, A).gem, 0, "Gold pickaxe finds no Rare Gems");
});

test("test mode: only NEW_MATERIALS_TEST_WALLETS", async () => {
  clock = 0; const db = makeDb(); seed(db, A, 4); seed(db, B, 4);
  const env = { NEW_MATERIALS_TEST_WALLETS: A };
  await mineN(db, A, 150, env); await mineN(db, B, 150, env);
  assert.ok(special(minersOf(db, A)) > 0);
  assert.equal(special(minersOf(db, B)), 0);
});

test("a progress upload can neither erase nor invent the new materials", async () => {
  clock = 0; const db = makeDb(); seed(db, A, 4, { purple: 7, gold: 5, gem: 1 });
  const stale = P(4); // an old page that does not know the new materials
  assert.equal((await call(db, A, "PUT", "/api/player/progress", { progress: stale, baseVersion: versionOf(db, A) })).status, 200);
  assert.deepEqual([minersOf(db, A).purple, minersOf(db, A).gold, minersOf(db, A).gem], [7, 5, 1]);
  const inflated = P(4, { purple: 999, gold: 999, gem: 999 });
  await call(db, A, "PUT", "/api/player/progress", { progress: inflated, baseVersion: versionOf(db, A) });
  assert.deepEqual([minersOf(db, A).purple, minersOf(db, A).gold, minersOf(db, A).gem], [7, 5, 1]);
  // A first upload for a brand-new wallet cannot bring them either.
  await call(db, B, "PUT", "/api/player/progress", { progress: inflated, baseVersion: 0 });
  assert.equal(special(minersOf(db, B)), 0);
});

test("mining cycles include them when on (decided at start), and collect adds them once", async () => {
  clock = 0; const db = makeDb(); seed(db, A, 4);
  const env = { ...ON, MINING_CYCLES_ENABLED: "true", MINING_CYCLE_ROLLS: "200" };
  await call(db, A, "POST", "/api/player/mining/start", {}, env);
  const y = JSON.parse(db.sqlite.prepare("SELECT yield_json FROM mining_cycles").get().yield_json);
  assert.ok(y.purple > 0 && y.gold > 0, JSON.stringify(y));
  clock = 1800;
  const c = await call(db, A, "POST", "/api/player/mining/collect", {}, env);
  assert.equal(c.status, 200);
  assert.deepEqual([minersOf(db, A).purple, minersOf(db, A).gold, minersOf(db, A).gem], [y.purple, y.gold, y.gem]);
});
