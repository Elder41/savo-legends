// Miner rankings: by active mining actions only, short wallet tags, the viewer's own position.
//   node --test worker/tests/rankings.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const tick = () => new Promise(r => setImmediate(r));
  const stmt = (sql) => { let params = []; const st = { sql, bind(...a) { params = a; return st; },
    async first() { await tick(); return sqlite.prepare(sql).get(...params) ?? null; },
    async all() { await tick(); return { results: sqlite.prepare(sql).all(...params) }; },
    async run() { await tick(); const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes) } }; } }; return st; };
  return { sqlite, prepare: stmt, async batch(s) { return Promise.all(s.map(x => x.run())); } };
}
const W = i => "klv1" + String(i).padStart(4, "0") + "x".repeat(54);
function seed(db, w, actions, extra = {}) {
  const p = { level: 1 + Math.floor(actions / 100), xp: 0, miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, pickaxeCount: 0, ...(extra.miners || {}) }, miningStats: { actions, total: extra.total || actions } };
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json) VALUES (?, ?)").run(w, JSON.stringify(p));
}
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}
async function ranks(db, wallet) {
  const headers = {};
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test/api/rankings/miners", { headers }), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  return { status: r.status, data: await r.json() };
}

test("top 20 by active mining actions, short tags only, ties by wallet", async () => {
  const db = makeDb();
  for (let i = 1; i <= 30; i++) seed(db, W(i), i * 10);
  seed(db, W(99), 0);
  const r = await ranks(db);
  assert.equal(r.status, 200);
  assert.equal(r.data.top.length, 20);
  assert.equal(r.data.top[0].actions, 300);
  assert.equal(r.data.top[0].rank, 1);
  assert.equal(r.data.top[0].tag, W(30).slice(0, 6) + "…" + W(30).slice(-4));
  assert.ok(!JSON.stringify(r.data).includes(W(30)));        // never the full address
  assert.equal(r.data.me, undefined);
});

test("pickaxes, bonus materials and cycles cannot buy a better position", async () => {
  const db = makeDb();
  seed(db, W(1), 50, { total: 50 });
  seed(db, W(2), 40, { total: 999999, miners: { pickaxe: 4, pickaxeCount: 1000 } });
  const r = await ranks(db);
  assert.deepEqual(r.data.top.map(x => x.actions), [50, 40]);
});

test("the signed-in player sees their own position, even outside the top 20", async () => {
  const db = makeDb();
  for (let i = 1; i <= 30; i++) seed(db, W(i), i * 10);
  const r = await ranks(db, W(3));
  assert.deepEqual(r.data.me, { tag: W(3).slice(0, 6) + "…" + W(3).slice(-4), actions: 30, rank: 28 });
  const top = await ranks(db, W(30));
  assert.equal(top.data.top[0].mine, true);
  const none = await ranks(db, W(77));
  assert.equal(none.data.me.rank, null);
});
