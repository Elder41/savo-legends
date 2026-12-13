// Tests for the KLV market: materials held by the server, a reservation, and delivery only after the
// server has checked the confirmed Klever payment (97% to the seller, 3% to the fee wallet).
// Runs worker.js against an in-memory SQLite stand-in for D1 and a stubbed Klever API.
//   node --test worker/tests/klv-market.test.mjs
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

const ENV = { PLAYER_SESSION_SECRET: SECRET, KLV_FEE_WALLET: FEE, KLEVER_API };
let ip = 0;
async function call(db, wallet, method, pathname, body, env = ENV) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.2." + (++ip % 250) + "." + (ip >> 8) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, ...env });
  return { status: r.status, data: await r.json() };
}
const create = (db, w, giveItem, giveAmount, priceKlv, env) => call(db, w, "POST", "/api/player/klv-market/create", { giveItem, giveAmount, priceKlv }, env);
const reserve = (db, w, offerId) => call(db, w, "POST", "/api/player/klv-market/reserve", { offerId });
const confirm = (db, w, reservationId, txHash) => call(db, w, "POST", "/api/player/klv-market/confirm", { reservationId, txHash });
const cancel = (db, w, offerId) => call(db, w, "POST", "/api/player/klv-market/cancel", { offerId });
const list = (db, w) => call(db, w, "GET", "/api/market/klv-offers");
const offerStatus = (db, id) => db.sqlite.prepare("SELECT status FROM klv_offers WHERE id = ?").get(id).status;

async function setup() {
  clockOffset = 0;
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, {}); seed(db, C, {});
  const c = await create(db, S, "stone", 10, "20");
  assert.equal(c.status, 200, JSON.stringify(c.data));
  return { db, offerId: c.data.result.offerId };
}

test("KLV trading stays closed until a valid fee wallet is configured", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 });
  assert.equal((await create(db, S, "stone", 1, "5", { PLAYER_SESSION_SECRET: SECRET })).status, 503);
  assert.equal((await create(db, S, "stone", 1, "5", { PLAYER_SESSION_SECRET: SECRET, KLV_FEE_WALLET: "klvlltm53p8dx0v0wa9akl6.aram4yvcnsc7nz4ks5etfxr" })).status, 503);
  assert.equal((await call(db, null, "GET", "/api/market/klv-offers", undefined, { PLAYER_SESSION_SECRET: SECRET })).data.enabled, false);
  assert.equal(miners(db, S).stone, 100);
});

test("listing holds the materials and shows the 3% split without the full seller address", async () => {
  const { db } = await setup();
  assert.equal(miners(db, S).stone, 90);
  const l = await list(db, B);
  assert.equal(l.data.enabled, true);
  assert.equal(l.data.feePercent, 3);
  const o = l.data.offers[0];
  assert.deepEqual([o.give_item, o.give_amount, o.price_klv, o.seller_klv, o.fee_klv, o.reserved], ["stone", 10, "20", "19.4", "0.6", false]);
  assert.ok(!JSON.stringify(l.data).includes(S));
});

test("invalid KLV offers are refused and change nothing", async () => {
  const db = makeDb(); seed(db, S, { stone: 5, crystal: 50 });
  assert.equal((await create(db, S, "crystal", 1, "5")).status, 400, "crystals are not sold for KLV");
  assert.equal((await create(db, S, "stone", 1, "0.5")).status, 400, "minimum 1 KLV");
  assert.equal((await create(db, S, "stone", 1, "abc")).status, 400);
  assert.equal((await create(db, S, "stone", 1, "1.1234567")).status, 400, "max 6 decimals");
  assert.equal((await create(db, S, "stone", 6, "5")).status, 409, "not enough stone");
  assert.equal((await create(db, FEE, "stone", 1, "5")).status, 409, "fee wallet cannot sell");
  assert.equal(miners(db, S).stone, 5);
  assert.equal(version(db, S), 1);
});

test("reserve, pay 97%/3% in one transaction, and receive the materials", async () => {
  const { db, offerId } = await setup();
  const r = await reserve(db, B, offerId);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const res = r.data.result.reservation;
  assert.deepEqual(res.payments.map(p => [p.receiver, p.units, p.role]), [[S, 19400000, "seller"], [FEE, 600000, "fee"]]);
  assert.equal(res.memo, "SAVO:" + res.id);
  assert.ok(res.secondsLeft > 590);
  assert.equal((await reserve(db, C, offerId)).status, 409, "reserved for B");
  assert.equal((await cancel(db, S, offerId)).status, 409, "seller cannot cancel during payment");
  assert.equal((await list(db, C)).data.offers[0].reserved, true);

  const tx = pay(B, res.payments, { data: [Buffer.from(res.memo).toString("base64")] });
  const ok = await confirm(db, B, res.id, tx);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(miners(db, B).stone, 10);
  assert.equal(offerStatus(db, offerId), "sold");
  const again = await confirm(db, B, res.id, tx);
  assert.equal(again.status, 200);
  assert.equal(again.data.result.alreadyDelivered, true);
  assert.equal(miners(db, B).stone, 10, "never delivered twice");
  assert.equal(miners(db, S).stone, 90);
});

test("payments that do not match exactly are refused and deliver nothing", async () => {
  const { db, offerId } = await setup();
  const res = (await reserve(db, B, offerId)).data.result.reservation;
  const [seller, fee] = res.payments;
  const bad = {
    "wrong sender": pay(C, res.payments),
    "seller underpaid": pay(B, [{ ...seller, units: seller.units - 1 }, fee]),
    "fee missing": pay(B, [seller]),
    "fee to wrong wallet": pay(B, [seller, { ...fee, receiver: S }]),
    "extra transfer": pay(B, [...res.payments, fee]),
    "failed on chain": pay(B, res.payments, { status: "fail", resultCode: "Failed" }),
    "older than reservation": pay(B, res.payments, { timestamp: Math.floor(Date.now() / 1000) - 3600 }),
    "memo of another reservation": pay(B, res.payments, { data: [Buffer.from("SAVO:000000000000000000000000").toString("base64")] }),
    "other token": pay(B, res.payments)
  };
  chain.get(bad["other token"]).contract[0].parameter.assetId = "SAVO-ABCD";
  for (const [why, hash] of Object.entries(bad)) {
    const r = await confirm(db, B, res.id, hash);
    assert.equal(r.status, 409, why + ": " + JSON.stringify(r.data));
  }
  assert.equal(miners(db, B).stone, 0);
  assert.equal(offerStatus(db, offerId), "open");
});

test("a payment not yet indexed answers pending, then delivers", async () => {
  const { db, offerId } = await setup();
  const res = (await reserve(db, B, offerId)).data.result.reservation;
  const hash = "f".repeat(64);
  const p = await confirm(db, B, res.id, hash);
  assert.equal(p.status, 202);
  assert.equal(p.data.pending, true);
  chain.set(hash, { ...chain.get(pay(B, res.payments)), hash });
  assert.equal((await confirm(db, B, res.id, hash)).status, 200);
  assert.equal(miners(db, B).stone, 10);
});

test("one payment cannot be used for two reservations", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, {}); clockOffset = 0;
  const o1 = (await create(db, S, "stone", 10, "20")).data.result.offerId;
  const o2 = (await create(db, S, "stone", 10, "20")).data.result.offerId;
  const r1 = (await reserve(db, B, o1)).data.result.reservation;
  const r2 = (await reserve(db, B, o2)).data.result.reservation;
  const tx = pay(B, r1.payments);
  assert.equal((await confirm(db, B, r1.id, tx)).status, 200);
  assert.equal((await confirm(db, B, r2.id, tx)).status, 409);
  assert.equal(miners(db, B).stone, 10);
  assert.equal(offerStatus(db, o2), "open");
});

test("only the buyer who reserved can confirm", async () => {
  const { db, offerId } = await setup();
  const res = (await reserve(db, B, offerId)).data.result.reservation;
  const tx = pay(B, res.payments);
  assert.equal((await confirm(db, C, res.id, tx)).status, 404);
  assert.equal(miners(db, C).stone, 0);
});

test("simultaneous reservations: exactly one wins", async () => {
  const { db, offerId } = await setup();
  const rs = await Promise.all([reserve(db, B, offerId), reserve(db, C, offerId), reserve(db, B, offerId), reserve(db, C, offerId)]);
  const winners = new Set(rs.filter(r => r.status === 200).map(r => r.data.result.reservation.id));
  assert.equal(winners.size, 1, JSON.stringify(rs.map(r => r.status)));
});

test("simultaneous confirmations of one payment deliver once", async () => {
  const { db, offerId } = await setup();
  const res = (await reserve(db, B, offerId)).data.result.reservation;
  const tx = pay(B, res.payments);
  const rs = await Promise.all(Array.from({ length: 5 }, () => confirm(db, B, res.id, tx)));
  assert.ok(rs.every(r => r.status === 200), JSON.stringify(rs.map(r => [r.status, r.data.error])));
  assert.equal(miners(db, B).stone, 10);
});

test("an expired reservation reopens the offer only after the grace time", async () => {
  const { db, offerId } = await setup();
  const res = (await reserve(db, B, offerId)).data.result.reservation;
  clockOffset = 11 * 60;
  assert.equal((await reserve(db, C, offerId)).status, 409, "still in grace time");
  clockOffset = 16 * 60;
  const rc = await reserve(db, C, offerId);
  assert.equal(rc.status, 200);
  // B paid too late and C holds the offer now: nothing is delivered to B and the payment is recorded.
  const late = pay(B, res.payments);
  const r = await confirm(db, B, res.id, late);
  assert.equal(r.status, 409);
  assert.match(r.data.error, /recorded/);
  assert.equal(db.sqlite.prepare("SELECT status FROM klv_payments WHERE tx_hash = ?").get(late).status, "refund_needed");
  assert.equal(miners(db, B).stone, 0);
  const cRes = rc.data.result.reservation;
  assert.equal((await confirm(db, C, cRes.id, pay(C, cRes.payments))).status, 200);
  assert.equal(miners(db, C).stone, 10);
  clockOffset = 0;
});

test("a late payment is still delivered when nobody else reserved the offer", async () => {
  const { db, offerId } = await setup();
  const res = (await reserve(db, B, offerId)).data.result.reservation;
  clockOffset = 30 * 60;
  assert.equal((await confirm(db, B, res.id, pay(B, res.payments))).status, 200);
  assert.equal(miners(db, B).stone, 10);
  clockOffset = 0;
});

test("seller can cancel an unreserved offer and gets the materials back", async () => {
  const { db, offerId } = await setup();
  assert.equal((await cancel(db, B, offerId)).status, 403);
  const r = await cancel(db, S, offerId);
  assert.equal(r.status, 200);
  assert.equal(miners(db, S).stone, 100);
  assert.equal((await reserve(db, B, offerId)).status, 409);
});

test("you cannot buy your own offer, and at most 2 open reservations per buyer", async () => {
  const db = makeDb(); seed(db, S, { stone: 100 }); seed(db, B, {}); clockOffset = 0;
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await create(db, S, "stone", 1, "2")).data.result.offerId);
  assert.equal((await reserve(db, S, ids[0])).status, 409);
  assert.equal((await reserve(db, B, ids[0])).status, 200);
  assert.equal((await reserve(db, B, ids[1])).status, 200);
  const third = await reserve(db, B, ids[2]);
  assert.equal(third.status, 409);
  assert.match(third.data.error, /other reservations/);
});
