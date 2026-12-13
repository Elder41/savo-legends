// Tests for the shared Trade Hall: items held by the server while an offer is open, trades applied
// completely or not at all, 5% crystal fee, and no duplication under simultaneous requests.
// Runs worker.js against an in-memory SQLite stand-in for D1 (batch = one transaction).
//   node --test worker/tests/market.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
const S = "klv1sellerxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const B = "klv1buyerbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C = "klv1buyercccccccccccccccccccccccccccccccccccccccccccccccccccc";

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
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
    sqlite,
    prepare: stmt,
    // Like D1: all statements in one transaction; any error rolls everything back.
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
function P(miners) {
  return { level: 1, xp: 0, wins: 0, crystals: miners.crystal || 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, ...miners }, miningStats: { actions: 30, total: 0, days: 3 }, battleStartedAt: 0, marketOffers: [] };
}
function seed(db, wallet, miners) {
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(wallet, JSON.stringify(P(miners)));
}
const miners = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json).miners;
const version = (db, w) => db.sqlite.prepare("SELECT version FROM player_progress WHERE wallet_address = ?").get(w).version;
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}
let ip = 0;
async function call(db, wallet, method, pathname, body) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.1." + (++ip % 250) + "." + (ip >> 8) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  return { status: r.status, data: await r.json() };
}
const create = (db, w, giveItem, giveAmount, wantItem, wantAmount) => call(db, w, "POST", "/api/player/market/create", { giveItem, giveAmount, wantItem, wantAmount });
const accept = (db, w, offerId) => call(db, w, "POST", "/api/player/market/accept", { offerId });
const cancel = (db, w, offerId) => call(db, w, "POST", "/api/player/market/cancel", { offerId });
const list = (db, w) => call(db, w, "GET", "/api/market/offers");

test("trading requires sign-in", async () => {
  const db = makeDb();
  assert.equal((await create(db, null, "stone", 1, "copper", 1)).status, 401);
});

test("creating an offer holds the items and lists it without the full wallet", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 });
  const r = await create(db, S, "stone", 10, "copper", 2);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.progress.miners.stone, 90);
  assert.equal(miners(db, S).stone, 90);
  assert.equal(version(db, S), 2);
  const l = await list(db, S);
  assert.equal(l.data.offers.length, 1);
  assert.equal(l.data.offers[0].mine, true);
  assert.equal(l.data.offers[0].seller_tag, "klv1se…xxxx");
  assert.ok(!JSON.stringify(l.data).includes(S), "full seller address never listed");
  assert.equal((await list(db, null)).data.offers[0].mine, false);
});

test("invalid offers are refused and change nothing", async () => {
  const db = makeDb(); seed(db, S, { stone: 5 });
  assert.equal((await create(db, S, "stone", 10, "copper", 2)).status, 409);
  assert.equal((await create(db, S, "stone", 1, "stone", 2)).status, 400);
  assert.equal((await create(db, S, "stone", 0, "copper", 2)).status, 400);
  assert.equal((await create(db, S, "stone", 1.5, "copper", 2)).status, 400);
  assert.equal((await create(db, S, "gold", 1, "copper", 2)).status, 400);
  assert.equal(miners(db, S).stone, 5);
  assert.equal(version(db, S), 1);
});

test("at most 10 open offers per wallet", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 });
  for (let i = 0; i < 10; i++) assert.equal((await create(db, S, "stone", 1, "copper", 1)).status, 200);
  const r = await create(db, S, "stone", 1, "copper", 1);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /up to 10/);
  assert.equal(miners(db, S).stone, 90);
});

test("material for material: buyer pays, both receive, no fee", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, { copper: 5 });
  const id = (await create(db, S, "stone", 10, "copper", 2)).data.result.offerId;
  const r = await accept(db, B, id);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.result.fee, 0);
  assert.deepEqual([miners(db, B).stone, miners(db, B).copper], [10, 3]);
  assert.deepEqual([miners(db, S).stone, miners(db, S).copper], [90, 2]);
  assert.equal((await list(db, B)).data.offers.length, 0);
});

test("5% crystal fee: seller asks for crystals", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, { crystal: 50 });
  const id = (await create(db, S, "stone", 10, "crystal", 20)).data.result.offerId;
  const r = await accept(db, B, id);
  assert.equal(r.data.result.fee, 1);
  assert.equal(miners(db, B).crystal, 30);
  assert.equal(miners(db, S).crystal, 19);
});

test("5% crystal fee: seller offers crystals (rounded up)", async () => {
  const db = makeDb(); seed(db, S, { crystal: 41 }); seed(db, B, { iron: 5 });
  const id = (await create(db, S, "crystal", 41, "iron", 5)).data.result.offerId;
  const r = await accept(db, B, id);
  assert.equal(r.data.result.fee, 3); // ceil(41 * 0.05) = 3
  assert.equal(miners(db, B).crystal, 38);
  assert.equal(miners(db, S).iron, 5);
  assert.equal(miners(db, S).crystal, 0);
});

test("buyer without enough items: refused, nothing changes", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, { copper: 1 });
  const id = (await create(db, S, "stone", 10, "copper", 2)).data.result.offerId;
  const r = await accept(db, B, id);
  assert.equal(r.status, 409);
  assert.equal(miners(db, B).copper, 1);
  assert.equal(miners(db, S).stone, 90);
  assert.equal((await list(db, B)).data.offers.length, 1);
});

test("own offers cannot be accepted; only the seller can cancel; cancel returns the items", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, { copper: 5 });
  const id = (await create(db, S, "stone", 10, "copper", 2)).data.result.offerId;
  assert.equal((await accept(db, S, id)).status, 409);
  assert.equal((await cancel(db, B, id)).status, 403);
  const r = await cancel(db, S, id);
  assert.equal(r.status, 200);
  assert.equal(miners(db, S).stone, 100);
  assert.equal((await accept(db, B, id)).status, 409);
  assert.equal((await cancel(db, S, id)).status, 409, "cannot cancel twice");
  assert.equal(miners(db, S).stone, 100, "items returned only once");
});

test("two buyers at the same time: exactly one trade, seller paid once", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, { copper: 5 }); seed(db, C, { copper: 5 });
  const id = (await create(db, S, "stone", 10, "copper", 2)).data.result.offerId;
  const [rb, rc] = await Promise.all([accept(db, B, id), accept(db, C, id)]);
  assert.equal([rb, rc].filter(r => r.status === 200).length, 1);
  assert.equal(miners(db, S).copper, 2);
  assert.equal(miners(db, B).stone + miners(db, C).stone, 10);
  assert.equal(miners(db, B).copper + miners(db, C).copper, 8);
});

test("accept and cancel at the same time: one wins, nothing duplicated", async () => {
  for (let i = 0; i < 5; i++) {
    const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, { copper: 5 });
    const id = (await create(db, S, "stone", 10, "copper", 2)).data.result.offerId;
    const [ra, rc] = await Promise.all([accept(db, B, id), cancel(db, S, id)]);
    assert.equal([ra, rc].filter(r => r.status === 200).length, 1);
    const stoneTotal = miners(db, S).stone + miners(db, B).stone;
    const copperTotal = miners(db, S).copper + miners(db, B).copper;
    assert.equal(stoneTotal, 100, "stone neither created nor lost");
    assert.equal(copperTotal, 5, "copper neither created nor lost");
  }
});

test("many simultaneous creates cannot spend the same items twice", async () => {
  const db = makeDb(); seed(db, S, { stone: 10 });
  const rs = await Promise.all(Array.from({ length: 5 }, () => create(db, S, "stone", 10, "copper", 1)));
  assert.equal(rs.filter(r => r.status === 200).length, 1);
  assert.equal(miners(db, S).stone, 0);
  assert.equal((await list(db, S)).data.offers.length, 1);
});

test("a stale progress upload cannot bring back items held by an offer", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 });
  await create(db, S, "stone", 10, "copper", 2); // version 2
  const r = await call(db, S, "PUT", "/api/player/progress", { baseVersion: 1, progress: P({ stone: 100 }) });
  assert.equal(r.status, 409);
  assert.equal(miners(db, S).stone, 90);
});
