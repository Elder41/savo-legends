// Klever Blockchain v1.7.23 compatibility: the answers the new node and API can give (shared 400
// errors, 429 when busy, failed transfers with error receipts, multi-asset transactions, extra
// fields) never deliver a purchase that was not paid exactly, and never lose one that was.
// Same harness as shop.test.mjs. Nothing here changes the game: it only checks the server.
//   node --test worker/tests/klever-1-7-23.test.mjs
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
const answers = new Map();   // hash -> queued special answers (status + body), used once each
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith(KLEVER_API)) return realFetch(url, init);
  const hash = u.split("/").pop();
  if (answers.has(hash)) { const a = answers.get(hash).shift(); if (a) return new Response(JSON.stringify(a.body), { status: a.status }); }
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

test("v1.7.23: a transfer the chain rejected (status fail, error receipt) delivers nothing", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o, B, { status: "fail", resultCode: "InsufficientFunds",
    receipts: [{ type: 0, cID: 0, error: "insufficient funds", field: "amount" }] });
  const r = await confirm(db, B, o.id, tx);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /failed on the blockchain/);
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM used_payments").get().n, 0);
});

test("v1.7.23: a multi-asset transaction (KLV plus another asset) is not accepted as a shop payment", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o);
  const t = chain.get(tx);
  t.contract.push({ type: 0, typeString: "TransferContractType", parameter: { amount: 1, assetId: "SAVOFL-2RGS/1", toAddress: o.receiver } });
  const r = await confirm(db, B, o.id, tx);
  assert.equal(r.status, 409);
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 0);
});

test("v1.7.23: the API's shared 400 answer and its 429 'system busy' leave the payment pending, then it delivers once", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o);
  answers.set(tx, [
    { status: 400, body: { data: null, error: "validation error: transaction not indexed yet", code: "bad_request" } },
    { status: 429, body: { data: null, error: "system busy", code: "system_busy" } },
    { status: 503, body: { data: null, error: "service unavailable", code: "internal_issue" } }
  ]);
  for (let i = 0; i < 3; i++) {
    const p = await confirm(db, B, o.id, tx);
    assert.equal(p.status, 202, JSON.stringify(p.data));
    assert.equal(p.data.pending, true);
    assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 0);
  }
  const ok = await confirm(db, B, o.id, tx);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 10);
  assert.equal((await confirm(db, B, o.id, tx)).data.result.alreadyDelivered, true);
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 10, "never twice");
});

test("v1.7.23: new or extra fields in the transaction, and amounts written as text, are read correctly", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  const tx = payOrder(o, B, { kdaFee: { kda: "KLV", amount: 0 }, contracts: ["0"], version: 1, chainID: "108",
    receipts: [{ type: 0, cID: 0, from: B, to: o.receiver, value: o.units, assetId: "KLV" }] });
  chain.get(tx).contract[0].parameter.amount = String(o.units);
  const ok = await confirm(db, B, o.id, tx);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 10);
});

test("v1.7.23: a payment from another sender, or one cent short, is still refused", async () => {
  const db = fresh();
  const o = (await order(db, B, "pickaxes_10")).data.result.order;
  assert.equal((await confirm(db, B, o.id, payOrder(o, C))).status, 409);
  const short = pay(B, [{ receiver: o.receiver, units: o.units - 10000 }], { data: memo(o) });
  assert.equal((await confirm(db, B, o.id, short)).status, 409);
  assert.equal(progressOf(db, B).miners.pickaxeCount ?? 0, 0);
});
