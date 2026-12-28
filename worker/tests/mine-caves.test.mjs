// Savore Caves: level and pickaxe checked by the server, same units per dig everywhere.
//   node --test worker/tests/mine-caves.test.mjs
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

const setP = (db, w, level, pickaxe) => { const p = P(pickaxe); p.level = level; db.sqlite.prepare("INSERT OR REPLACE INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(w, JSON.stringify(p)); };
const dig = (db, body) => call(db, A, "POST", "/api/player/mine", body, {});

test("each cave needs its level and pickaxe, checked by the server", async () => {
  const db = makeDb();
  for (const [lv, pk, open] of [[1, 1, [0]], [4, 4, [0]], [5, 1, [0, 1]], [10, 2, [0, 1]], [10, 3, [0, 1, 2]], [19, 4, [0, 1, 2]], [20, 3, [0, 1, 2]], [20, 4, [0, 1, 2, 3]]]) {
    for (let cave = 0; cave < 4; cave++) {
      setP(db, A, lv, pk);
      const r = await dig(db, { cave });
      assert.equal(r.status, open.includes(cave) ? 200 : 403, `lv ${lv} pickaxe ${pk} cave ${cave}`);
      if (r.status === 403) { assert.match(r.data.error, /locked/); assert.equal(versionOf(db, A), 1); }
    }
  }
});

test("an unknown cave is refused; no cave means the first one", async () => {
  const db = makeDb(); setP(db, A, 50, 4);
  for (const cave of [-1, 4, 1.5, "1", null, {}, [1]]) assert.equal((await dig(db, { cave })).status, 400, JSON.stringify(cave));
  assert.equal(versionOf(db, A), 1);
  assert.equal((await dig(db, {})).status, 200);
  assert.equal((await dig(db, undefined)).status, 200);
});

test("same units per dig in every cave, only the mix changes", async () => {
  const db = makeDb(), N = 2400, sum = [];
  for (let cave = 0; cave < 4; cave++) {
    setP(db, A, 50, 4);
    const t = { stone: 0, copper: 0, iron: 0, crystal: 0 };
    for (let i = 0; i < N; i++) { if (i % 300 === 0) setP(db, A, 50, 4); const r = await dig(db, { cave }); assert.equal(r.status, 200, JSON.stringify(r.data)); for (const k in t) { assert.ok(r.data.drops[k] >= 0); t[k] += r.data.drops[k]; } }
    sum.push(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, +(v / N).toFixed(2)])));
  }
  console.log(JSON.stringify(sum));
  const total = s => s.stone + s.copper + s.iron + s.crystal;
  for (const s of sum) { assert.ok(Math.abs(total(s) - total(sum[0])) / total(sum[0]) < 0.07); assert.ok(Math.abs(s.crystal - 0.22) < 0.05); }
  assert.ok(sum[1].copper > sum[0].copper * 1.5 && sum[2].iron > sum[0].iron * 1.2 && sum[3].iron > sum[2].iron);
});
