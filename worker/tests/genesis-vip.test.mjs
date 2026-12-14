// SAVO Genesis VIP (Phase 1) tests: store discounts for holders of the 24 Genesis NFTs (SAVOFL-2RGS),
// read from a SIMULATED blockchain. Off by default, test wallets only, discount fixed in the order and
// enforced by the payment check, one card = one wallet at a time, treasury excluded, admin read-only.
//   node --test worker/tests/genesis-vip.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const MIGRATION = readFileSync(path.join(here, "..", "migrations", "0008_genesis_vip.sql"), "utf8");
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
const B = "klv10f0gm9xczxk4n8exnqe59gujjyt543j7ptpyhkj8mhf4n79xeshqhqdp63";   // valid test addresses (no real owner)
const C = "klv1k9afsdv97yggeuexy866qn3xkp25elhw53lnhd63uyggadt3fkyqrfkevp";
const D = "klv1v8nlrl6pcgah9295wjlve8uae98eyn7y4eht2a5022d872zjs4nscek370";
const SHOP = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr";   // shop receiver = owner/treasury
const ADMIN = "klv1geut04s5n3xe8pxmkh2wv2zpd8x4j0kdj93qc8ngrm3edwj4ns7sfksw5p";
const KLEVER_API = "https://klever-api.test";

function makeDb(withTable = true) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  if (withTable) sqlite.exec(MIGRATION);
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
const P = () => ({ level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0,
  chests: { common: 0, rare: 0, epic: 0, legendary: 0 }, heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
  miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1 }, miningStats: { actions: 30, total: 0, days: 3 }, battleStartedAt: 0, marketOffers: [] });
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}

// ---- simulated blockchain: transactions + who holds which Genesis NFT ----
const chain = new Map();
let nfts = {};          // wallet -> { nonce: qty }
let apiDown = false, ownershipCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith(KLEVER_API)) return realFetch(url, init);
  const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  let m = /\/v1\.0\/address\/(klv1[0-9a-z]+)\/collection\/([A-Z0-9-]+)\?/.exec(u);
  if (m) {
    ownershipCalls++;
    if (apiDown) return J({ error: "down" }, 503);
    const mine = nfts[m[1]] || {};
    const col = Object.entries(mine).filter(([, q]) => q > 0).map(([n, q]) => ({ address: m[1], collection: m[2], assetId: m[2] + "/" + n, nftNonce: Number(n), balance: q }));
    col.push({ address: m[1], collection: "OTHER-1234", assetId: "OTHER-1234/4", nftNonce: 4, balance: 1 });   // other collections never count
    return J({ data: { collection: col }, pagination: { totalPages: 1 }, error: "" });
  }
  m = /\/v1\.0\/assets\/holders\/([A-Z0-9-]+)\?/.exec(u);
  if (m) {
    if (apiDown) return J({ error: "down" }, 503);
    const accounts = Object.entries(nfts).filter(([, c]) => Object.values(c).some(q => q > 0)).map(([address, c]) => ({ address, assetId: m[1], balance: Object.values(c).reduce((a, q) => a + q, 0) }));
    return J({ data: { accounts }, pagination: { totalPages: 1 }, error: "" });
  }
  const hash = u.split("/").pop();
  if (!chain.has(hash)) return J({ data: null, error: "transaction not found", code: "internal_issue" }, 404);
  return J({ data: { transaction: chain.get(hash) }, error: "", code: "successful" });
};
let hashN = 0;
function pay(sender, receiver, units, memo) {
  const hash = (++hashN).toString(16).padStart(64, "0");
  chain.set(hash, { hash, sender, status: "success", resultCode: "Ok", timestamp: Math.floor(Date.now() / 1000), blockNum: 1,
    contract: [{ type: 0, typeString: "TransferContractType", parameter: { amount: units, assetId: "KLV", toAddress: receiver } }],
    data: [Buffer.from(memo).toString("base64")] });
  return hash;
}
let clockOffset = 0;
const realNow = Date.now;
Date.now = () => realNow() + clockOffset * 1000;

const PRICES = JSON.stringify({ pickaxes_10: "125", pickaxes_100: "1100", pickaxes_1000: "11000" });
const WPRICES = JSON.stringify({ smg: "100", harpoon: "150", flamer: "200" });
const BASE = { PLAYER_SESSION_SECRET: SECRET, KLEVER_API, SHOP_ENABLED: "true", SHOP_RECEIVER_WALLET: SHOP, SHOP_PRICES: PRICES,
  SWAMP_WEAPONS_ENABLED: "true", SWAMP_WEAPON_PRICES: WPRICES, GENESIS_TREASURY_WALLETS: SHOP, GENESIS_ADMIN_WALLETS: ADMIN };
const VIP = { ...BASE, GENESIS_VIP_ENABLED: "true" };
let ip = 0;
async function call(db, wallet, method, pathname, body, env) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.9." + (++ip % 250) + "." + (ip >> 8) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, ...env });
  return { status: r.status, data: await r.json() };
}
const order = (db, w, product, env = VIP) => call(db, w, "POST", "/api/player/shop/order", { product }, env);
const confirm = (db, w, orderId, txHash, env = VIP) => call(db, w, "POST", "/api/player/shop/confirm", { orderId, txHash }, env);
const wOrder = (db, w, weapon, env = VIP) => call(db, w, "POST", "/api/player/swamp-weapons/order", { weapon }, env);
const uses = db => db.sqlite.prepare("SELECT * FROM genesis_vip_uses ORDER BY created_at, order_id").all();
let seq = 0;
function fresh(withTable = true) {
  clockOffset = (++seq) * 100000;   // a new clock window per test: the per-isolate cache never leaks between tests
  apiDown = false; nfts = { [SHOP]: {} };
  for (let n = 1; n <= 24; n++) nfts[SHOP][n] = 1;
  const db = makeDb(withTable);
  for (const w of [B, C, D, SHOP, ADMIN]) db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(w, JSON.stringify(P()));
  return db;
}
const give = (nonce, to) => { for (const w of Object.keys(nfts)) if (nfts[w][nonce]) nfts[w][nonce] = 0; (nfts[to] = nfts[to] || {})[nonce] = 1; };

test("VIP is OFF by default: normal prices and the blockchain is not even asked", async () => {
  const db = fresh(); give(4, B);
  const before = ownershipCalls;
  const r = await order(db, B, "pickaxes_10", BASE);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.result.order.klv, "125");
  assert.equal(r.data.result.vip.active, false);
  assert.equal(ownershipCalls, before, "no ownership lookup while VIP is off");
  assert.equal(uses(db).length, 0);
});

test("without migration 0008 the discount stays off (orders still work at the normal price)", async () => {
  const db = fresh(false); give(4, B);
  const r = await order(db, B, "pickaxes_10");
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.result.order.klv, r.data.result.vip.reason], ["125", "not_ready"]);
});

test("each rarity gets its discount (5, 6, 8, 10 %), fixed in the order and recorded", async () => {
  const want = { 1: "118.75", 2: "117.5", 3: "115", 4: "112.5" };   // 125 KLV minus 5 / 6 / 8 / 10 %
  for (const nonce of [1, 2, 3, 4]) {
    const db = fresh(); give(nonce + 4 * 2, B);   // Lucía's cards 9..12 (same rarity order)
    const r = await order(db, B, "pickaxes_10");
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.result.order.klv, want[nonce]);
    assert.equal(r.data.result.order.listKlv, "125");
    assert.deepEqual(r.data.result.vip, { active: true, rarity: ["Common", "Rare", "Epic", "Legendary"][nonce - 1], discountPercent: [5, 6, 8, 10][nonce - 1], card: nonce + 8 });
    const u = uses(db);
    assert.equal(u.length, 1);
    assert.deepEqual([u[0].wallet, u[0].nonce, u[0].list_units, u[0].price_units, u[0].source], [B, nonce + 8, 125000000, r.data.result.order.units, "shop"]);
  }
});

test("several cards: the best rarity counts, never a sum of discounts", async () => {
  const db = fresh(); give(1, B); give(6, B); give(11, B);   // Common, Rare, Epic
  const r = await order(db, B, "pickaxes_100");
  assert.deepEqual([r.data.result.order.klv, r.data.result.vip.rarity, r.data.result.vip.card], ["1012", "Epic", 11]);
});

test("the payment must be exactly the discounted price: paying the normal price is refused, the right one delivers once", async () => {
  const db = fresh(); give(4, B);
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  assert.equal(o.units, 112500000);
  const wrong = await confirm(db, B, o.id, pay(B, SHOP, 125000000, o.memo));
  assert.equal(wrong.status, 409, "the normal price does not match a discounted order");
  const ok = await confirm(db, B, o.id, pay(B, SHOP, o.units, o.memo));
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.progress.miners.pickaxeCount, 10);
});

test("no card, another collection, or a card of someone else: normal price", async () => {
  const db = fresh(); give(4, C);
  const r = await order(db, B, "pickaxes_10");
  assert.deepEqual([r.data.result.order.klv, r.data.result.vip.reason], ["125", "no_card"]);
});

test("test mode: only the listed test wallets get the discount", async () => {
  const db = fresh(); give(4, B); give(8, C);
  const env = { ...BASE, GENESIS_VIP_TEST_WALLETS: C };
  assert.equal((await order(db, B, "pickaxes_10", env)).data.result.order.klv, "125");
  assert.equal((await order(db, C, "pickaxes_10", env)).data.result.order.klv, "112.5");
});

test("treasury wallets (unsold cards) get no discount", async () => {
  const db = fresh();
  const r = await call(db, SHOP, "GET", "/api/shop/products", undefined, { ...VIP, SHOP_RECEIVER_WALLET: D });
  assert.equal(r.data.vip.reason, "treasury");
  assert.equal(r.data.products[0].price_klv, "125");
});

test("a sold card moves its benefit: the new owner gets it, the old owner loses it, never both at once", async () => {
  const db = fresh(); give(4, B);
  assert.equal((await order(db, B, "pickaxes_10")).data.result.order.klv, "112.5");
  give(4, C);   // B sells / transfers card #4 to C
  assert.deepEqual([(await order(db, B, "pickaxes_10")).data.result.order.klv], ["125"], "old owner: no discount");
  const c1 = await order(db, C, "pickaxes_10");
  assert.deepEqual([c1.data.result.order.klv, c1.data.result.vip.reason], ["125", "card_in_use"], "the card was used by B in the last 24 h");
  clockOffset += 86401;
  const c2 = await order(db, C, "pickaxes_10");
  assert.equal(c2.data.result.order.klv, "112.5", "after the lock time the new owner gets the benefit");
  assert.deepEqual(uses(db).map(u => [u.wallet, u.nonce]), [[B, 4], [C, 4]]);
});

test("two wallets racing with the same card: only one discounted order", async () => {
  const db = fresh(); give(4, B);
  nfts[C] = { 4: 1 };   // a lagging API shows the card in both wallets
  const [r1, r2] = await Promise.all([order(db, B, "pickaxes_10"), order(db, C, "pickaxes_10")]);
  const disc = [r1, r2].filter(r => r.status === 200 && r.data.result.vip.active);
  assert.equal(disc.length, 1, JSON.stringify([r1.data, r2.data]));
  assert.equal(new Set(uses(db).map(u => u.wallet)).size, 1);
});

test("if the blockchain cannot be read, VIP orders wait instead of guessing a price", async () => {
  const db = fresh(); give(4, B); apiDown = true;
  const r = await order(db, B, "pickaxes_10");
  assert.equal(r.status, 503);
  assert.match(r.data.error, /Could not check your Genesis NFT/);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM shop_orders").get().n, 0);
  assert.equal((await order(db, B, "pickaxes_10", BASE)).status, 200, "with VIP off the shop is not affected");
});

test("Swamp Defense weapons get the same discount; a repeated order keeps its price", async () => {
  const db = fresh(); give(12, B);   // Lucía Legendary
  const r = await wOrder(db, B, "flamer");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.result.order.klv, r.data.result.order.listKlv, r.data.result.order.weapon], ["180", "200", "flamer"]);
  const again = await wOrder(db, B, "flamer");
  assert.deepEqual([again.data.result.reused, again.data.result.order.id, again.data.result.order.klv], [true, r.data.result.order.id, "180"]);
  assert.equal(uses(db)[0].source, "swamp-weapon");
  const list = await call(db, B, "GET", "/api/swamp/weapons", undefined, VIP);
  assert.deepEqual(list.data.weapons.map(w => [w.id, w.price_klv, w.list_price_klv]), [["smg", "90", "100"], ["harpoon", "135", "150"], ["flamer", "180", "200"]]);
  assert.equal(list.data.vip.rarity, "Legendary");
});

test("the shop list shows VIP prices only to a verified holder; guests see normal prices", async () => {
  const db = fresh(); give(2, B);
  const mineList = await call(db, B, "GET", "/api/shop/products", undefined, VIP);
  assert.deepEqual(mineList.data.products.map(p => [p.price_klv, p.list_price_klv]), [["117.5", "125"], ["1034", "1100"], ["10340", "11000"]]);
  const guest = await call(db, null, "GET", "/api/shop/products", undefined, VIP);
  assert.deepEqual(guest.data.products.map(p => [p.price_klv, p.list_price_klv]), [["125", undefined], ["1100", undefined], ["11000", undefined]]);
  assert.equal(guest.data.vip, undefined);
});

test("discount settings: custom values are used, invalid values fall back to 5/6/8/10 %", async () => {
  const db = fresh(); give(4, B);
  assert.equal((await order(db, B, "pickaxes_10", { ...VIP, GENESIS_VIP_DISCOUNT_BPS: "[100,200,300,2000]" })).data.result.order.klv, "100");
  for (const bad of ["[100,200,300]", "[0,1,2,3]", "[100,200,300,5000]", "nonsense"]) {
    const db2 = fresh(); give(4, B);
    assert.equal((await order(db2, B, "pickaxes_10", { ...VIP, GENESIS_VIP_DISCOUNT_BPS: bad })).data.result.order.klv, "112.5", bad);
  }
});

test("admin panel: admins only, read-only view of the 24 cards, sold / available and discount use", async () => {
  const db = fresh(); give(4, B); give(9, C);
  assert.equal((await call(db, null, "GET", "/api/admin/genesis", undefined, VIP)).status, 401);
  assert.equal((await call(db, B, "GET", "/api/admin/genesis", undefined, VIP)).status, 403);
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  await confirm(db, B, o.id, pay(B, SHOP, o.units, o.memo));
  await order(db, C, "pickaxes_100");
  const r = await call(db, ADMIN, "GET", "/api/admin/genesis", undefined, VIP);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const a = r.data;
  assert.deepEqual([a.supply, a.sold, a.available, a.chainError], [24, 2, 22, null]);
  assert.deepEqual([a.cards[3].fighter, a.cards[3].rarity, a.cards[3].owners], ["Kenji", "Legendary", [{ wallet: B, quantity: 1, treasury: false }]]);
  assert.deepEqual([a.cards[8].fighter, a.cards[8].rarity, a.cards[8].owners[0].wallet], ["Lucía", "Common", C]);
  assert.equal(a.cards[0].owners[0].treasury, true);
  assert.deepEqual(a.discounts.map(d => d.percent), [5, 6, 8, 10]);
  assert.deepEqual([a.status.enabled, a.status.tableReady, a.status.lockHours], [true, true, 24]);
  assert.deepEqual([a.totals.orders, a.totals.delivered, a.totals.discountKlv], [2, 1, "12.5"]);
  assert.deepEqual(a.uses.map(u => [u.wallet, u.card, u.status]).sort(), [[B, 4, "delivered"], [C, 9, "pending"]].sort());
  const rows = db.sqlite.prepare("SELECT COUNT(*) AS n FROM genesis_vip_uses").get().n;
  await call(db, ADMIN, "GET", "/api/admin/genesis", undefined, VIP);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM genesis_vip_uses").get().n, rows, "the panel never writes");
});

// ---- the real wrangler.toml: Genesis VIP in TEST MODE only ----
test("wrangler.toml: VIP in test mode only, for the test wallet; every other player keeps the normal price", async () => {
  const toml = readFileSync(path.join(here, "..", "..", "wrangler.toml"), "utf8");
  const v = (name) => { const m = toml.match(new RegExp("^" + name + "\\s*=\\s*\"([^\"]*)\"", "m")); return m ? m[1] : undefined; };
  assert.equal(v("GENESIS_VIP_ENABLED"), undefined, "the VIP must not be open to everyone");
  const T = v("GENESIS_VIP_TEST_WALLETS");
  assert.ok(T && !T.includes(","), "exactly one test wallet");
  assert.equal(v("GENESIS_TREASURY_WALLETS"), SHOP, "the owner wallet is the treasury");
  assert.equal(v("GENESIS_ADMIN_WALLETS"), SHOP);
  const env = { ...BASE, GENESIS_VIP_TEST_WALLETS: T, GENESIS_TREASURY_WALLETS: v("GENESIS_TREASURY_WALLETS"), GENESIS_ADMIN_WALLETS: v("GENESIS_ADMIN_WALLETS") };
  const db = fresh();
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(T, JSON.stringify(P()));
  // An ordinary player, even one holding a Genesis NFT: normal price and no blockchain lookup.
  give(8, B);
  const before = ownershipCalls;
  const r = await order(db, B, "pickaxes_10", env);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.result.order.klv, "125");
  assert.equal(ownershipCalls, before, "no ownership lookup for players outside the test");
  // The treasury (owner) holds the other 23: no discount either (and the shop wallet cannot buy).
  const own = await call(db, SHOP, "GET", "/api/shop/products", undefined, env);
  assert.equal(own.data.products.find(x => x.id === "pickaxes_10").price_klv, "125");
  assert.equal((await order(db, SHOP, "pickaxes_10", env)).status, 409);
  // The test wallet without a Genesis NFT: normal price. With Kenji Common (#1): 5 % off.
  assert.equal((await order(db, T, "pickaxes_10", env)).data.result.order.klv, "125");
  give(1, T); clockOffset += 120;
  const t = await order(db, T, "pickaxes_100", env);
  assert.equal(t.status, 200, JSON.stringify(t.data));
  assert.equal(t.data.result.order.klv, "1045");
  assert.deepEqual(t.data.result.vip, { active: true, rarity: "Common", discountPercent: 5, card: 1 });
  // Without migration 0008 nothing changes, even for the test wallet.
  const noTable = fresh(false);
  noTable.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(T, JSON.stringify(P()));
  give(1, T);
  assert.equal((await order(noTable, T, "pickaxes_10", env)).data.result.order.klv, "125");
});
