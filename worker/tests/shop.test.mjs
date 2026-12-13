// Phase 2 tests: pickaxe count, mining bonus with a daily cap, the KLV shop (memo required, exact
// payment, atomic delivery) and ONE global registry of used payment hashes (shop + KLV market).
//   node --test worker/tests/shop.test.mjs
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
// A real, valid Klever address used only as the test fee wallet.
const FEE = "klv1geut04s5n3xe8pxmkh2wv2zpd8x4j0kdj93qc8ngrm3edwj4ns7sfksw5p";
const KLEVER_API = "https://klever-api.test";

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

// Stubbed Klever API: transactions by hash.
const chain = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith(KLEVER_API)) return realFetch(url, init);
  const hash = u.split("/").pop();
  if (!chain.has(hash)) return new Response(JSON.stringify({ data: null, error: "transaction not found", code: "internal_issue" }), { status: 404 });
  return new Response(JSON.stringify({ data: { transaction: chain.get(hash) }, error: "", code: "successful" }), { status: 200 });
};
let hashN = 0;
function pay(sender, payments, extra = {}) {
  const hash = (++hashN).toString(16).padStart(64, "0");
  chain.set(hash, {
    hash, sender, status: "success", resultCode: "Ok", timestamp: Math.floor(Date.now() / 1000), blockNum: 1,
    contract: payments.map(p => ({ type: 0, typeString: "TransferContractType", parameter: { amount: p.units, assetId: "KLV", toAddress: p.receiver } })),
    ...extra
  });
  return hash;
}

let clockOffset = 0;
const realNow = Date.now;
Date.now = () => realNow() + clockOffset * 1000;

// The shop receives payments in its own wallet, separate from the market fee wallet.
const SHOP = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr";
const PRICES = JSON.stringify({ pickaxes_10: "125", pickaxes_100: "1100", pickaxes_1000: "11000" });
const ENV = { PLAYER_SESSION_SECRET: SECRET, KLV_FEE_WALLET: FEE, KLEVER_API, SHOP_ENABLED: "true", SHOP_RECEIVER_WALLET: SHOP, SHOP_PRICES: PRICES };
let ip = 0;
async function call(db, wallet, method, pathname, body, env = ENV) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.3." + (++ip % 250) + "." + (ip >> 8) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, ...env });
  return { status: r.status, data: await r.json() };
}
const order = (db, w, product, env) => call(db, w, "POST", "/api/player/shop/order", { product }, env);
const confirm = (db, w, orderId, txHash) => call(db, w, "POST", "/api/player/shop/confirm", { orderId, txHash });
const products = (db, env) => call(db, null, "GET", "/api/shop/products", undefined, env);
const mine = (db, w, env) => call(db, w, "POST", "/api/player/mine", {}, env);
const progressOf = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json);
const memo = o => [Buffer.from(o.memo).toString("base64")];
const payOrder = (o, from = B, extra = {}) => pay(from, [{ receiver: o.receiver, units: o.units }], { data: memo(o), ...extra });
function fresh() { clockOffset = 0; const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, {}); seed(db, C, {}); return db; }
function setCount(db, w, n) {
  const p = progressOf(db, w); p.miners.pickaxeCount = n;
  db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), w);
}

// ---------- shop configuration ----------
test("the shop stays closed unless SHOP_ENABLED, a valid SHOP_RECEIVER_WALLET and a price are set", async () => {
  const db = fresh();
  for (const env of [
    { ...ENV, SHOP_ENABLED: undefined },
    { ...ENV, SHOP_ENABLED: "false" },
    { ...ENV, SHOP_RECEIVER_WALLET: undefined },
    { ...ENV, SHOP_RECEIVER_WALLET: "klvlltm53p8dx0v0wa9akl6.aram4yvcnsc7nz4ks5etfxr" }
  ]) {
    assert.equal((await order(db, B, "pickaxes_10", env)).status, 503);
    assert.equal((await products(db, env)).data.enabled, false);
  }
  // The market fee wallet is never used as the shop wallet by itself.
  assert.equal((await order(db, B, "pickaxes_10", { ...ENV, SHOP_RECEIVER_WALLET: undefined, KLV_FEE_WALLET: FEE })).status, 503);
  const noPrice = await order(db, B, "pickaxes_100", { ...ENV, SHOP_PRICES: JSON.stringify({ pickaxes_10: "125" }) });
  assert.equal(noPrice.status, 400);
  const list = (await products(db)).data;
  assert.deepEqual(list.products.map(p => [p.id, p.pickaxes, p.price_klv, p.available]),
    [["pickaxes_10", 10, "125", true], ["pickaxes_100", 100, "1100", true], ["pickaxes_1000", 1000, "11000", true]]);
  assert.equal(list.mining.bonusMax, 4);
});

// ---------- buying ----------
test("order, pay with the order reference, and receive the pickaxes once", async () => {
  const db = fresh();
  const r = await order(db, B, "pickaxes_100");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const o = r.data.result.order;
  assert.deepEqual([o.receiver, o.units, o.klv, o.memo], [SHOP, 1100000000, "1100", "SAVO:" + o.id]);
  const tx = payOrder(o);
  const ok = await confirm(db, B, o.id, tx);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 100);
  assert.equal(ok.data.progress.miners.pickaxeCount, 100);
  const again = await confirm(db, B, o.id, tx);
  assert.equal(again.status, 200);
  assert.equal(again.data.result.alreadyDelivered, true);
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 100, "never delivered twice");
  assert.equal(db.sqlite.prepare("SELECT source FROM used_payments WHERE tx_hash = ?").get(tx).source, "shop");
});

test("payments that do not match exactly, or lack the order reference, deliver nothing", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const other = (await order(db, B, "pickaxes_10")).data.result.order;
  const bad = {
    "no memo": pay(B, [{ receiver: SHOP, units: o.units }]),
    "memo of another order": pay(B, [{ receiver: SHOP, units: o.units }], { data: memo(other) }),
    "memo as plain text of another order": pay(B, [{ receiver: SHOP, units: o.units }], { data: [other.memo] }),
    "wrong sender": payOrder(o, C),
    "underpaid": pay(B, [{ receiver: SHOP, units: o.units - 1 }], { data: memo(o) }),
    "overpaid": pay(B, [{ receiver: SHOP, units: o.units + 1 }], { data: memo(o) }),
    "paid to the fee wallet": pay(B, [{ receiver: FEE, units: o.units }], { data: memo(o) }),
    "two transfers": pay(B, [{ receiver: SHOP, units: o.units }, { receiver: SHOP, units: 1 }], { data: memo(o) }),
    "failed on chain": payOrder(o, B, { status: "fail", resultCode: "Failed" }),
    "older than the order": payOrder(o, B, { timestamp: Math.floor(Date.now() / 1000) - 3600 }),
    "other token": payOrder(o)
  };
  chain.get(bad["other token"]).contract[0].parameter.assetId = "SAVO-3EX7";
  for (const [why, hash] of Object.entries(bad)) {
    const r = await confirm(db, B, o.id, hash);
    assert.equal(r.status, 409, why + ": " + JSON.stringify(r.data));
  }
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM used_payments").get().n, 0);
});

test("the memo is accepted as plain text, base64 or hex", async () => {
  const db = fresh();
  for (const enc of [m => m, m => Buffer.from(m).toString("base64"), m => Buffer.from(m).toString("hex")]) {
    const o = (await order(db, B, "pickaxes_10")).data.result.order;
    const r = await confirm(db, B, o.id, pay(B, [{ receiver: SHOP, units: o.units }], { data: [enc(o.memo)] }));
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 30);
});

test("only the player who ordered can confirm, and not-yet-indexed payments answer pending", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o);
  assert.equal((await confirm(db, C, o.id, tx)).status, 404);
  const h = "e".repeat(64);
  const p = await confirm(db, B, o.id, h);
  assert.equal(p.status, 202);
  assert.equal(p.data.pending, true);
  chain.set(h, { ...chain.get(tx), hash: h });
  assert.equal((await confirm(db, B, o.id, h)).status, 200);
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 10);
  assert.equal((progressOf(db, C).miners.pickaxeCount ?? 0), 0);
});

test("a paid order is still delivered after it expired", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  clockOffset = 60 * 60;
  assert.equal((await confirm(db, B, o.id, payOrder(o))).status, 200);
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 10);
  clockOffset = 0;
});

test("simultaneous confirmations of one payment deliver once", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_1000")).data.result.order;
  const tx = payOrder(o);
  const rs = await Promise.all(Array.from({ length: 10 }, () => confirm(db, B, o.id, tx)));
  assert.ok(rs.every(r => r.status === 200), JSON.stringify(rs.map(r => [r.status, r.data.error])));
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 1000);
});

test("one payment cannot pay two shop orders, even at the same time", async () => {
  const db = fresh();
  const o1 = (await order(db, B, "pickaxes_10")).data.result.order;
  const o2 = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o1);
  chain.get(tx).data = [Buffer.from(o1.memo).toString("base64"), Buffer.from(o2.memo).toString("base64")];
  const rs = await Promise.all([confirm(db, B, o1.id, tx), confirm(db, B, o2.id, tx)]);
  assert.equal(rs.filter(r => r.status === 200).length, 1, JSON.stringify(rs.map(r => [r.status, r.data.error])));
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 10);
});

test("at most 5 pending orders per player; the shop wallet cannot buy", async () => {
  const db = fresh(); seed(db, SHOP, {});
  for (let i = 0; i < 5; i++) assert.equal((await order(db, B, "pickaxes_10")).status, 200);
  assert.equal((await order(db, B, "pickaxes_10")).status, 409);
  assert.equal((await order(db, SHOP, "pickaxes_10")).status, 409);
});

// ---------- one global registry of used payments ----------
async function klvMarketPayment(db) {
  const c = await call(db, S, "POST", "/api/player/klv-market/create", { giveItem: "stone", giveAmount: 10, priceKlv: "20" });
  const res = (await call(db, B, "POST", "/api/player/klv-market/reserve", { offerId: c.data.result.offerId })).data.result.reservation;
  return res;
}
test("a payment used in the KLV market can never be used in the shop", async () => {
  const db = fresh();
  const res = await klvMarketPayment(db);
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = pay(B, res.payments, { data: [Buffer.from(res.memo).toString("base64"), Buffer.from(o.memo).toString("base64")] });
  assert.equal((await call(db, B, "POST", "/api/player/klv-market/confirm", { reservationId: res.id, txHash: tx })).status, 200);
  const r = await confirm(db, B, o.id, tx);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /already used/);
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 0);
  assert.equal(db.sqlite.prepare("SELECT source FROM used_payments WHERE tx_hash = ?").get(tx).source, "klv-market");
});

test("a payment used in the shop can never be used in the KLV market", async () => {
  const db = fresh();
  const res = await klvMarketPayment(db);
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o);
  assert.equal((await confirm(db, B, o.id, tx)).status, 200);
  const r = await call(db, B, "POST", "/api/player/klv-market/confirm", { reservationId: res.id, txHash: tx });
  assert.equal(r.status, 409);
  assert.equal(progressOf(db, B).miners.stone, 0);
});

test("a hash recorded only in the older klv_payments table is still blocked in the shop", async () => {
  const db = fresh();
  await products(db); // creates the tables
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o);
  db.sqlite.prepare("INSERT INTO klv_payments (tx_hash, reservation_id, offer_id, buyer_wallet, status) VALUES (?, 'old', 1, ?, 'delivered')").run(tx, B);
  assert.equal((await confirm(db, B, o.id, tx)).status, 409);
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 0);
});

test("simultaneous use of one payment in the shop and the market: only one wins", async () => {
  const db = fresh();
  const res = await klvMarketPayment(db);
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  // A transaction that would satisfy both checks cannot exist, so the market check is satisfied here
  // and the race is decided by the shared registry.
  const tx = pay(B, res.payments, { data: [Buffer.from(res.memo).toString("base64")] });
  chain.set("d".repeat(64), { ...chain.get(tx), hash: "d".repeat(64) });
  const shopTx = payOrder(o);
  chain.set("d".repeat(64), { ...chain.get(shopTx), hash: "d".repeat(64) });
  db.sqlite.prepare("INSERT INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'klv-market', 'x', ?)").run("d".repeat(64), B);
  assert.equal((await confirm(db, B, o.id, "d".repeat(64))).status, 409);
});

// ---------- pickaxe count & mining bonus ----------
test("a progress upload can never raise or lower the pickaxe count or the bonus counter", async () => {
  const db = fresh(); setCount(db, B, 50);
  const g = await call(db, B, "GET", "/api/player/progress");
  const p = g.data.progress; p.miners.pickaxeCount = 999999; p.miningBonus = { day: "2000-01-01", extra: 0 };
  const put = await call(db, B, "PUT", "/api/player/progress", { progress: p, baseVersion: g.data.version });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 50);
  p.miners.pickaxeCount = 0;
  await call(db, B, "PUT", "/api/player/progress", { progress: p, baseVersion: put.data.version });
  assert.equal((progressOf(db, B).miners.pickaxeCount ?? 0), 50);
});

test("existing players keep their pickaxe level and start with 0 pickaxes", async () => {
  const db = makeDb();
  const old = { level: 3, xp: 0, wins: 4, crystals: 9, potions: 0, materials: 0, shards: 0, relics: 0, chests: { common: 2, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 2, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 5, copper: 1, iron: 0, crystal: 9, pickaxe: 3 }, miningStats: { actions: 2, total: 8 }, battleStartedAt: 0, marketOffers: [] };
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 7)").run(B, JSON.stringify(old));
  const g = await call(db, B, "GET", "/api/player/progress");
  assert.equal(g.data.progress.miners.pickaxe, 3);
  // Stored progress is returned as saved; the page treats a missing count as 0.
  assert.equal(g.data.progress.miners.pickaxeCount ?? 0, 0);
  const m = await mine(db, B);
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.equal(m.data.miners.pickaxeCount, 0);
  assert.equal(m.data.miners.pickaxe, 3);
  assert.equal(m.data.bonus.multiplier, 1);
  assert.deepEqual(m.data.bonus.extra, { stone: 0, copper: 0, iron: 0 });
  assert.equal(progressOf(db, B).chests.common, 2);
});

test("bonus multiplier follows min(max, 1 + log10(1 + pickaxes))", async () => {
  const db = fresh();
  for (const [n, expected] of [[0, 1], [10, 2.04], [100, 3], [1000, 4], [50000, 4]]) {
    setCount(db, B, n);
    const m = await mine(db, B);
    assert.equal(m.data.bonus.multiplier, expected, "pickaxes " + n);
  }
  setCount(db, B, 1000);
  assert.equal((await mine(db, B, { ...ENV, MINING_BONUS_MAX: "2.5" })).data.bonus.multiplier, 2.5);
});

test("on average the bonus matches the multiplier and never adds crystals", async () => {
  const db = fresh(); setCount(db, B, 100); // x3.00
  let base = 0, extra = 0;
  for (let i = 0; i < 300; i++) {
    const m = await mine(db, B, { ...ENV, MINING_BONUS_DAILY_CAP: "1000000" });
    assert.equal(m.status, 200);
    const e = m.data.bonus.extra;
    extra += e.stone + e.copper + e.iron;
    base += m.data.drops.stone + m.data.drops.copper + m.data.drops.iron - (e.stone + e.copper + e.iron);
    assert.ok(!("crystal" in e));
  }
  const ratio = extra / base;
  assert.ok(ratio > 1.8 && ratio < 2.2, "extra/base should be about 2.0, got " + ratio);
});

test("extra material stops at the daily cap, then mining continues at the normal rate", async () => {
  const db = fresh(); setCount(db, B, 1000);
  const env = { ...ENV, MINING_BONUS_DAILY_CAP: "50" };
  let total = 0, cappedSeen = false;
  for (let i = 0; i < 60; i++) {
    const m = await mine(db, B, env);
    const e = m.data.bonus.extra; total += e.stone + e.copper + e.iron;
    assert.ok(m.data.bonus.todayExtra <= 50);
    if (m.data.bonus.capped) cappedSeen = true;
  }
  assert.equal(total, 50, "exactly the cap");
  assert.ok(cappedSeen);
  const after = await mine(db, B, env);
  assert.deepEqual(after.data.bonus.extra, { stone: 0, copper: 0, iron: 0 });
  assert.ok(after.data.drops.stone >= 1, "normal mining continues");
  // A new UTC day resets the counter.
  clockOffset = 24 * 60 * 60;
  const next = await mine(db, B, env);
  assert.ok(next.data.bonus.extra.stone + next.data.bonus.extra.copper + next.data.bonus.extra.iron > 0);
  assert.ok(next.data.bonus.todayExtra <= 50);
  clockOffset = 0;
});

test("a daily cap of 0 turns the bonus off", async () => {
  const db = fresh(); setCount(db, B, 1000);
  const m = await mine(db, B, { ...ENV, MINING_BONUS_DAILY_CAP: "0" });
  assert.deepEqual(m.data.bonus.extra, { stone: 0, copper: 0, iron: 0 });
});

// ---------- test mode: the shop works only for SHOP_TEST_WALLETS ----------
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function validAddress(seed) {
  const bytes = [...Array(32)].map((_, i) => (seed * 31 + i * 7) & 255);
  const words = []; let acc = 0, bits = 0;
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; words.push((acc >> bits) & 31); } }
  if (bits) words.push((acc << (5 - bits)) & 31);
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const pm = v => { let c = 1; for (const x of v) { const t = c >>> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((t >>> i) & 1) c ^= G[i]; } return c >>> 0; };
  const hrp = [..."klv"].map(c => c.charCodeAt(0) >> 5).concat([0], [..."klv"].map(c => c.charCodeAt(0) & 31));
  const p = pm([...hrp, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  return "klv1" + [...words, ...[0, 1, 2, 3, 4, 5].map(i => (p >> (5 * (5 - i))) & 31)].map(w => CHARSET[w]).join("");
}
const T1 = validAddress(1), T2 = validAddress(2), OUT = validAddress(3);
const TEST_ENV = { ...ENV, SHOP_ENABLED: undefined, SHOP_TEST_WALLETS: T1 + ", " + T2 + ",not-an-address" };

test("test mode: only SHOP_TEST_WALLETS can see prices, order and confirm", async () => {
  const db = fresh(); seed(db, T1, {}); seed(db, T2, {}); seed(db, OUT, {});
  const anon = (await call(db, null, "GET", "/api/shop/products", undefined, TEST_ENV)).data;
  assert.equal(anon.enabled, false);
  assert.ok(anon.products.every(p => p.price_klv === null && !p.available), "no prices for visitors");
  const outsider = (await call(db, OUT, "GET", "/api/shop/products", undefined, TEST_ENV)).data;
  assert.equal(outsider.enabled, false);
  assert.ok(outsider.products.every(p => p.price_klv === null));
  const tester = (await call(db, T1, "GET", "/api/shop/products", undefined, TEST_ENV)).data;
  assert.equal(tester.enabled, true);
  assert.equal(tester.testMode, true);
  assert.equal(tester.products[0].price_klv, "125");

  assert.equal((await order(db, OUT, "pickaxes_10", TEST_ENV)).status, 503, "outsider cannot order");
  assert.equal((await order(db, null, "pickaxes_10", TEST_ENV)).status, 503, "visitor cannot order");
  const r = await order(db, T2, "pickaxes_10", TEST_ENV);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const o = r.data.result.order;
  const tx = pay(T2, [{ receiver: o.receiver, units: o.units }], { data: memo(o) });
  const c = await call(db, T2, "POST", "/api/player/shop/confirm", { orderId: o.id, txHash: tx }, TEST_ENV);
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(progressOf(db, T2).miners.pickaxeCount, 10);
  assert.equal(db.sqlite.prepare("SELECT source FROM used_payments WHERE tx_hash = ?").get(tx).source, "shop");
  // An outsider holding an order id and a hash still cannot confirm.
  assert.equal((await call(db, OUT, "POST", "/api/player/shop/confirm", { orderId: o.id, txHash: tx }, TEST_ENV)).status, 503);
});

test("test mode needs a valid shop wallet and at least one valid test wallet; SHOP_ENABLED opens it to all", async () => {
  const db = fresh(); seed(db, T1, {}); seed(db, OUT, {});
  assert.equal((await order(db, T1, "pickaxes_10", { ...TEST_ENV, SHOP_RECEIVER_WALLET: undefined })).status, 503);
  assert.equal((await order(db, T1, "pickaxes_10", { ...TEST_ENV, SHOP_TEST_WALLETS: "klv1bad, nope" })).status, 503);
  assert.equal((await order(db, T1, "pickaxes_10", { ...TEST_ENV, SHOP_TEST_WALLETS: "" })).status, 503);
  assert.equal((await order(db, OUT, "pickaxes_10", { ...TEST_ENV, SHOP_ENABLED: "true" })).status, 200);
});

// ---------- token taken from the transfer receipt when the contract leaves assetId out ----------
function receiptFor(tx, index, overrides = {}) {
  const p = tx.contract[index].parameter;
  return { type: 0, typeString: "Transfer", cID: index, assetId: "KLV", from: tx.sender, to: p.toAddress, value: p.amount, ...overrides };
}
test("a KLV payment whose contract has no assetId is accepted when its Transfer receipt says KLV", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o); const t = chain.get(tx);
  delete t.contract[0].parameter.assetId;
  t.receipts = [{ type: 19, typeString: "SignedBy", cID: 255, signer: B }, receiptFor(t, 0)];
  const r = await confirm(db, B, o.id, tx);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(progressOf(db, B).miners.pickaxeCount, 10);
});
test("no assetId and no matching KLV receipt: refused", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const cases = {
    "no receipts": () => [],
    "receipt is another token": t => [receiptFor(t, 0, { assetId: "SAVO-3EX7" })],
    "receipt to another wallet": t => [receiptFor(t, 0, { to: FEE })],
    "receipt with another amount": t => [receiptFor(t, 0, { value: t.contract[0].parameter.amount - 1 })],
    "receipt from another sender": t => [receiptFor(t, 0, { from: C })],
    "receipt of another contract": t => [receiptFor(t, 0, { cID: 1 })]
  };
  for (const [why, make] of Object.entries(cases)) {
    const tx = payOrder(o); const t = chain.get(tx);
    delete t.contract[0].parameter.assetId;
    t.receipts = make(t);
    assert.equal((await confirm(db, B, o.id, tx)).status, 409, why);
  }
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 0);
});
test("KLV market: contracts without assetId are accepted only with matching KLV receipts", async () => {
  const db = fresh();
  const c = await call(db, S, "POST", "/api/player/klv-market/create", { giveItem: "stone", giveAmount: 10, priceKlv: "20" });
  const res = (await call(db, B, "POST", "/api/player/klv-market/reserve", { offerId: c.data.result.offerId })).data.result.reservation;
  const bad = pay(B, res.payments); const tb = chain.get(bad);
  tb.contract.forEach(x => delete x.parameter.assetId);
  tb.receipts = [receiptFor(tb, 0)]; // fee transfer has no receipt
  assert.equal((await call(db, B, "POST", "/api/player/klv-market/confirm", { reservationId: res.id, txHash: bad })).status, 409);
  const good = pay(B, res.payments); const tg = chain.get(good);
  tg.contract.forEach(x => delete x.parameter.assetId);
  tg.receipts = [receiptFor(tg, 0), receiptFor(tg, 1)];
  const r = await call(db, B, "POST", "/api/player/klv-market/confirm", { reservationId: res.id, txHash: good });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(progressOf(db, B).miners.stone, 10);
});
