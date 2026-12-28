// Pixel Arena outfits: looks only, KLV only, one of each per wallet, ownership kept by the server.
//   node --test worker/tests/outfits.test.mjs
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
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, ...miners }, miningStats: { actions: 0, total: 0 }, battleStartedAt: 0, marketOffers: [] };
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

// ---------- outfit shop helpers ----------
const OPRICES = JSON.stringify({ c: "150", r: "400", e: "1000", l: "2500" });
const OENV = { ...ENV, ARENA_OUTFITS_ENABLED: "true", ARENA_OUTFIT_PRICES: OPRICES };
const olist = (db, w, env = OENV) => call(db, w, "GET", "/api/shop/outfits", undefined, env);
const oord = (db, w, outfit, env = OENV) => call(db, w, "POST", "/api/player/outfits/order", { outfit }, env);
const oconf = (db, w, orderId, txHash, env = OENV) => call(db, w, "POST", "/api/player/outfits/confirm", { orderId, txHash }, env);
const ownedBy = async (db, w, env = OENV) => (await olist(db, w, env)).data.owned;

test("closed by default: no prices, nothing can be ordered; unknown outfits are refused", async () => {
  const db = fresh();
  for (const env of [ENV, { ...OENV, ARENA_OUTFITS_ENABLED: undefined }, { ...OENV, ARENA_OUTFIT_PRICES: undefined }, { ...OENV, ARENA_OUTFIT_PRICES: "oops" }, { ...OENV, SHOP_RECEIVER_WALLET: "klv1notvalid" }]) {
    const l = (await olist(db, B, env)).data; assert.equal(l.enabled, false); assert.deepEqual(l.prices, {});
    assert.equal((await oord(db, B, "zarion_c", env)).status, 503);
  }
  for (const bad of ["zarion", "zarion_x", "ZARION_c", "__proto__", "", null, 5, "smg", ["zarion_c"]]) assert.equal((await oord(db, B, bad)).status, 400, String(bad));
  assert.equal((await oord(db, B, "zarion_l", { ...OENV, ARENA_OUTFIT_PRICES: JSON.stringify({ c: "150" }) })).status, 400);
  assert.equal((await oord(db, null, "zarion_c")).status, 401);
  assert.deepEqual((await olist(db, null)).data, { ok: true, enabled: true, testMode: false, signedIn: false, owned: [], prices: { c: "150", r: "400", e: "1000", l: "2500" } });
});

test("test mode: only the listed wallet sees prices and can buy", async () => {
  const db = fresh(), env = { ...ENV, ARENA_TEST_WALLETS: FEE, ARENA_OUTFIT_PRICES: OPRICES }; seed(db, FEE, {});
  assert.equal((await olist(db, B, env)).data.enabled, false); assert.equal((await oord(db, B, "zarion_c", env)).status, 503);
  const st = async w => (await call(db, w, "GET", "/api/arena/status", undefined, env)).data;
  assert.equal((await st(B)).outfitShop, undefined); assert.equal((await st(null)).outfitShop, undefined); assert.equal((await st(FEE)).outfitShop.prices.c, "150");
  const t = (await olist(db, FEE, env)).data; assert.equal(t.enabled, true); assert.equal(t.testMode, true);
  assert.equal((await oord(db, FEE, "zarion_c", env)).status, 200);
});

test("each rarity costs its price; paid with the reference it is owned once, and never changes the progress", async () => {
  const db = fresh();
  for (const [id, klv] of [["zarion_c", 150], ["aquaria_r", 400], ["terrak_e", 1000], ["noctaris_l", 2500]]) {
    const r = await oord(db, B, id); assert.equal(r.status, 200, JSON.stringify(r.data)); const o = r.data.result.order;
    assert.deepEqual([o.outfit, o.receiver, o.units, o.klv, o.memo], [id, SHOP, klv * 1e6, String(klv), "SAVO:" + o.id]);
    assert.equal((await oord(db, B, id)).data.result.order.id, o.id);
    const tx = payOrder(o), c = await oconf(db, B, o.id, tx); assert.equal(c.status, 200, JSON.stringify(c.data)); assert.ok(c.data.owned.includes(id));
    assert.equal((await oconf(db, B, o.id, tx)).data.result.alreadyDelivered, true); assert.equal((await oord(db, B, id)).status, 409);
  }
  assert.deepEqual(await ownedBy(db, B), ["aquaria_r", "noctaris_l", "terrak_e", "zarion_c"]); assert.deepEqual(await ownedBy(db, C), []);
  assert.equal(version(db, B), 1);
  assert.deepEqual((await call(db, B, "GET", "/api/arena/status", undefined, OENV)).data.outfitShop.owned, ["aquaria_r", "noctaris_l", "terrak_e", "zarion_c"]);
});

test("wrong payments are refused: amount, receiver, sender, missing reference, failed, old, a cheaper outfit's payment", async () => {
  const db = fresh(), o = (await oord(db, B, "zarion_l")).data.result.order, cheap = (await oord(db, B, "zarion_c")).data.result.order;
  for (const h of [pay(B, [{ receiver: o.receiver, units: o.units - 1 }], { data: memo(o) }), pay(B, [{ receiver: FEE, units: o.units }], { data: memo(o) }), pay(C, [{ receiver: o.receiver, units: o.units }], { data: memo(o) }),
    pay(B, [{ receiver: o.receiver, units: o.units }]), payOrder(o, B, { status: "fail" }), payOrder(o, B, { timestamp: Math.floor(Date.now() / 1000) - 3600 }), payOrder(cheap)]) assert.equal((await oconf(db, B, o.id, h)).status, 409);
  assert.equal((await oconf(db, B, o.id, "f".repeat(64))).status, 202); assert.deepEqual(await ownedBy(db, B), []);
  assert.equal((await oconf(db, C, o.id, payOrder(o))).status, 404);
});

test("one payment is never used twice and orders do not cross between shops", async () => {
  const db = fresh(), a = (await oord(db, B, "zarion_c")).data.result.order, tx = payOrder(a); assert.equal((await oconf(db, B, a.id, tx)).status, 200);
  const b = (await oord(db, B, "terrak_c")).data.result.order; assert.equal((await oconf(db, B, b.id, tx)).status, 409);
  const p = (await order(db, B, "pickaxes_10")).data.result.order; assert.equal((await confirm(db, B, p.id, tx)).status, 409);
  const pt = payOrder(p), bt = payOrder(b);
  assert.equal((await confirm(db, B, b.id, bt)).status, 404); assert.equal((await oconf(db, B, p.id, pt)).status, 404);
  assert.equal((await call(db, B, "POST", "/api/player/swamp-weapons/confirm", { orderId: b.id, txHash: bt }, { ...OENV, SWAMP_WEAPONS_ENABLED: "true", SWAMP_WEAPON_PRICES: '{"smg":"25"}' })).status, 404);
  assert.equal((await confirm(db, B, p.id, pt)).status, 200); assert.equal((await oconf(db, B, b.id, bt)).status, 200);
});

test("paying twice keeps the extra payment for a refund; many confirms at once deliver once; outfits stay after closing", async () => {
  const db = fresh(), first = (await oord(db, B, "zephir_r")).data.result.order; clockOffset = 11 * 60;
  const second = (await oord(db, B, "zephir_r")).data.result.order; assert.notEqual(second.id, first.id);
  const t1 = payOrder(first), t2 = payOrder(second), rs = await Promise.all(Array.from({ length: 8 }, () => oconf(db, B, second.id, t2)));
  assert.ok(rs.every(r => r.status === 200), JSON.stringify(rs.map(r => r.data.error)));
  const late = await oconf(db, B, first.id, t1); assert.equal(late.status, 409); assert.equal(late.data.refundNeeded, true);
  assert.deepEqual({ ...db.sqlite.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").get(first.id) }, { status: "refund_needed", tx_hash: t1 });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM shop_orders WHERE wallet = ? AND status = 'delivered'").get(B).n, 1);
  assert.deepEqual(await ownedBy(db, B, ENV), ["zephir_r"]);
  assert.deepEqual((await call(db, B, "GET", "/api/arena/status", undefined, ENV)).data.outfitShop, { enabled: false, testMode: false, signedIn: true, owned: ["zephir_r"], prices: {} });
});

test("wrangler.toml: approved prices, paid to the shop wallet, seen only by the owner's test wallet for now", async () => {
  const { readFileSync } = await import("node:fs"), toml = readFileSync(path.join(here, "..", "..", "wrangler.toml"), "utf8");
  const v = name => { const m = toml.match(new RegExp("^" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", "m")); return m ? (m[2] ?? m[3]) : undefined; };
  const env = { PLAYER_SESSION_SECRET: SECRET, KLEVER_API, SHOP_RECEIVER_WALLET: v("SHOP_RECEIVER_WALLET"), ARENA_TEST_WALLETS: v("ARENA_TEST_WALLETS"), ARENA_OUTFIT_PRICES: v("ARENA_OUTFIT_PRICES"), ARENA_OUTFITS_ENABLED: v("ARENA_OUTFITS_ENABLED") };
  const db = fresh(); assert.equal(env.ARENA_OUTFITS_ENABLED, undefined); assert.equal((await olist(db, B, env)).data.enabled, false);
  const o = (await olist(db, env.ARENA_TEST_WALLETS, env)).data; assert.equal(o.testMode, true); assert.deepEqual(o.prices, { c: "150", r: "400", e: "1000", l: "2500" }); assert.equal(env.SHOP_RECEIVER_WALLET, SHOP);
});
