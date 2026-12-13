// Swamp Defense weapon shop: KLV only, one of each weapon per wallet, ownership kept by the server.
// Reuses the pickaxe shop payment checks (memo required, exact amount, one global registry of hashes).
//   node --test worker/tests/swamp-weapons.test.mjs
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

// ---------- weapon shop helpers ----------
const WPRICES = JSON.stringify({ smg: "100", harpoon: "150", flamer: "200" });
const WENV = { ...ENV, SWAMP_WEAPONS_ENABLED: "true", SWAMP_WEAPON_PRICES: WPRICES };
const wlist = (db, w, env = WENV) => call(db, w, "GET", "/api/swamp/weapons", undefined, env);
const word = (db, w, weapon, env = WENV) => call(db, w, "POST", "/api/player/swamp-weapons/order", { weapon }, env);
const wconf = (db, w, orderId, txHash, env = WENV) => call(db, w, "POST", "/api/player/swamp-weapons/confirm", { orderId, txHash }, env);
const ownedBy = async (db, w, env = WENV) => (await wlist(db, w, env)).data.owned;

test("weapon shop: closed by default; prices are hidden and nothing can be ordered", async () => {
  const db = fresh();
  for (const env of [ENV, { ...WENV, SWAMP_WEAPONS_ENABLED: undefined }, { ...WENV, SWAMP_WEAPONS_ENABLED: "false" },
    { ...WENV, SHOP_RECEIVER_WALLET: undefined }, { ...WENV, SHOP_RECEIVER_WALLET: "klv1notvalid" }]) {
    const l = (await wlist(db, B, env)).data;
    assert.equal(l.enabled, false);
    assert.ok(l.weapons.every(w => w.price_klv === null && w.available === false));
    assert.equal((await word(db, B, "smg", env)).status, 503);
  }
  // a weapon without a price is not for sale
  assert.equal((await word(db, B, "flamer", { ...WENV, SWAMP_WEAPON_PRICES: JSON.stringify({ smg: "100" }) })).status, 400);
  assert.equal((await word(db, B, "laser", WENV)).status, 400);
  const open = (await wlist(db, B)).data;
  assert.deepEqual(open.weapons.map(w => [w.id, w.price_klv, w.available, w.owned]),
    [["smg", "100", true, false], ["harpoon", "150", true, false], ["flamer", "200", true, false]]);
});

test("weapon shop test mode: only the listed test wallet can buy; others see it closed", async () => {
  const db = fresh();
  const env = { ...ENV, SWAMP_WEAPONS_TEST_WALLETS: FEE, SWAMP_WEAPON_PRICES: WPRICES };
  seed(db, FEE, {});
  assert.equal((await wlist(db, B, env)).data.enabled, false);
  assert.equal((await word(db, B, "smg", env)).status, 503);
  const t = (await wlist(db, FEE, env)).data;
  assert.equal(t.enabled, true); assert.equal(t.testMode, true);
  const r = await word(db, FEE, "smg", env);
  assert.equal(r.status, 200, JSON.stringify(r.data));
});

test("order, pay with the order reference, and own the weapon once (confirm is idempotent)", async () => {
  const db = fresh();
  const r = await word(db, B, "harpoon");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const o = r.data.result.order;
  assert.deepEqual([o.weapon, o.receiver, o.units, o.klv, o.memo], ["harpoon", SHOP, 150000000, "150", "SAVO:" + o.id]);
  // asking again gives the SAME open order
  assert.equal((await word(db, B, "harpoon")).data.result.order.id, o.id);
  const tx = payOrder(o);
  const c = await wconf(db, B, o.id, tx);
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.deepEqual(c.data.owned, ["harpoon"]);
  assert.deepEqual(await ownedBy(db, B), ["harpoon"]);
  assert.deepEqual(await ownedBy(db, C), []);
  const again = await wconf(db, B, o.id, tx);
  assert.equal(again.data.result.alreadyDelivered, true);
  // cannot buy it twice
  assert.equal((await word(db, B, "harpoon")).status, 409);
  const l = (await wlist(db, B)).data.weapons.find(w => w.id === "harpoon");
  assert.deepEqual([l.owned, l.available], [true, false]);
  // weapons never touch the game progress
  assert.equal(version(db, B), 1);
});

test("wrong payments are refused: amount, receiver, sender, missing reference, failed tx, old tx", async () => {
  const db = fresh();
  const o = (await word(db, B, "smg")).data.result.order;
  const cases = [
    pay(B, [{ receiver: o.receiver, units: o.units - 1 }], { data: memo(o) }),
    pay(B, [{ receiver: FEE, units: o.units }], { data: memo(o) }),
    pay(C, [{ receiver: o.receiver, units: o.units }], { data: memo(o) }),
    pay(B, [{ receiver: o.receiver, units: o.units }]),
    payOrder(o, B, { status: "fail" }),
    payOrder(o, B, { timestamp: Math.floor(Date.now() / 1000) - 3600 })
  ];
  for (const h of cases) assert.equal((await wconf(db, B, o.id, h)).status, 409);
  assert.deepEqual(await ownedBy(db, B), []);
  // not on chain yet: wait, nothing given
  const w = await wconf(db, B, o.id, "f".repeat(64));
  assert.equal(w.status, 202);
  assert.deepEqual(await ownedBy(db, B), []);
});

test("one payment can never be used twice: not for another weapon, not in the pickaxe shop", async () => {
  const db = fresh();
  const a = (await word(db, B, "smg")).data.result.order;
  const tx = payOrder(a);
  assert.equal((await wconf(db, B, a.id, tx)).status, 200);
  const b = (await word(db, B, "flamer")).data.result.order;
  assert.equal((await wconf(db, B, b.id, tx)).status, 409);
  const p = (await order(db, B, "pickaxes_10")).data.result.order;
  assert.equal((await confirm(db, B, p.id, tx)).status, 409);
  // a weapon order cannot be confirmed through the pickaxe shop, nor the reverse
  const pt = payOrder(p);
  assert.equal((await confirm(db, B, b.id, pt)).status, 404);
  assert.equal((await wconf(db, B, p.id, pt)).status, 404);
  assert.equal((await confirm(db, B, p.id, pt)).status, 200);
});

test("another wallet cannot confirm my order", async () => {
  const db = fresh();
  const o = (await word(db, B, "smg")).data.result.order;
  const tx = payOrder(o);
  assert.equal((await wconf(db, C, o.id, tx)).status, 404);
  assert.deepEqual(await ownedBy(db, C), []);
});

test("paying an expired order AND a new one: the weapon is owned once and the extra payment is kept for a refund", async () => {
  const db = fresh();
  const first = (await word(db, B, "flamer")).data.result.order;
  clockOffset = 11 * 60; // the first order expires
  const second = (await word(db, B, "flamer")).data.result.order;
  assert.notEqual(second.id, first.id);
  const t1 = payOrder(first), t2 = payOrder(second);
  assert.equal((await wconf(db, B, second.id, t2)).status, 200);
  const late = await wconf(db, B, first.id, t1);
  assert.equal(late.status, 409);
  assert.equal(late.data.refundNeeded, true);
  assert.deepEqual(await ownedBy(db, B), ["flamer"]);
  const row = db.sqlite.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").get(first.id);
  assert.deepEqual([row.status, row.tx_hash], ["refund_needed", t1]);
  assert.ok(db.sqlite.prepare("SELECT 1 FROM used_payments WHERE tx_hash = ?").get(t1));
});

test("the same payment confirmed many times at once delivers exactly once", async () => {
  const db = fresh();
  const o = (await word(db, B, "smg")).data.result.order;
  const tx = payOrder(o);
  const rs = await Promise.all(Array.from({ length: 8 }, () => wconf(db, B, o.id, tx)));
  assert.ok(rs.every(r => r.status === 200), JSON.stringify(rs.map(r => [r.status, r.data.error])));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM used_payments WHERE tx_hash = ?").get(tx).n, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM shop_orders WHERE wallet = ? AND status = 'delivered'").get(B).n, 1);
});

test("weapons bought stay owned (and visible) even after the shop closes", async () => {
  const db = fresh();
  const o = (await word(db, B, "smg")).data.result.order;
  assert.equal((await wconf(db, B, o.id, payOrder(o))).status, 200);
  const closed = (await wlist(db, B, ENV)).data;
  assert.equal(closed.enabled, false);
  assert.deepEqual(closed.owned, ["smg"]);
  // without sign-in nobody owns anything
  assert.deepEqual((await wlist(db, null)).data.owned, []);
});

test("wrangler.toml: weapon shop open to every signed-in player at 25 / 50 / 35 KLV, paid to the shop wallet", async () => {
  const { readFileSync } = await import("node:fs");
  const toml = readFileSync(path.join(here, "..", "..", "wrangler.toml"), "utf8");
  const v = (name) => { const m = toml.match(new RegExp("^" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", "m")); return m ? (m[2] ?? m[3]) : undefined; };
  const env = { PLAYER_SESSION_SECRET: SECRET, KLEVER_API, SHOP_RECEIVER_WALLET: v("SHOP_RECEIVER_WALLET"),
    SWAMP_WEAPONS_TEST_WALLETS: v("SWAMP_WEAPONS_TEST_WALLETS"), SWAMP_WEAPON_PRICES: v("SWAMP_WEAPON_PRICES"), SWAMP_WEAPONS_ENABLED: v("SWAMP_WEAPONS_ENABLED") };
  assert.equal(env.SWAMP_WEAPONS_ENABLED, "true");
  const db = fresh();
  for (const w of [B, C]) {
    const l = (await wlist(db, w, env)).data;
    assert.equal(l.enabled, true); assert.equal(l.testMode, false);
    assert.deepEqual(l.weapons.map(x => [x.id, x.price_klv]), [["smg", "25"], ["harpoon", "50"], ["flamer", "35"]]);
  }
  // guests see the prices (like the pickaxe shop) but must sign in to order
  const guest = (await wlist(db, null, env)).data;
  assert.equal(guest.signedIn, false);
  assert.deepEqual(guest.owned, []);
  assert.equal((await call(db, null, "POST", "/api/player/swamp-weapons/order", { weapon: "smg" }, env)).status, 401);
  const o = (await word(db, B, "smg", env)).data.result.order;
  assert.deepEqual([o.units, o.receiver], [25000000, v("SHOP_RECEIVER_WALLET")]);
});
