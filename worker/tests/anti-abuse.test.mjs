// Anti-abuse protections: starter items locked for every market, verified mining days to trade,
// a server-side daily mining limit (500), a daily battle reward limit (50), and the risk log.
// Runs worker.js against an in-memory SQLite stand-in for D1 (batch = one transaction).
//   node --test worker/tests/anti-abuse.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
const MIGRATION_0007 = (await import("node:fs")).readFileSync(path.join(here, "..", "migrations", "0007_risk_events.sql"), "utf8");
const FEE = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr";
const MAIN = "klv1mainmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm";
const alt = (i) => "klv1alt" + String(i).padStart(55, "a");

function makeDb({ riskTable = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  if (riskTable) sqlite.exec(MIGRATION_0007);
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

// ---- helpers ----
function P({ miners = {}, chests = {}, days = 0, actions = 0, locked } = {}) {
  const p = { level: 1, xp: 0, wins: 0, crystals: miners.crystal || 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0, ...chests },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, pickaxeCount: 0, ...miners },
    miningStats: { actions, total: 0, days }, battleStartedAt: 0, marketOffers: [] };
  if (locked) p.locked = locked;
  return p;
}
const STARTER = { miners: { stone: 300, copper: 200, iron: 100, crystal: 100 }, chests: { common: 5, rare: 5 } };
function seed(db, wallet, opts) {
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(wallet, JSON.stringify(P(opts)));
}
const prog = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json);
const ver = (db, w) => db.sqlite.prepare("SELECT version FROM player_progress WHERE wallet_address = ?").get(w).version;
const risks = (db, kind) => db.sqlite.prepare("SELECT * FROM risk_events WHERE kind = ? ORDER BY id").all(kind);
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
Date.now = () => realNow() + clock;
// Daily counters follow UTC days: start a test at 12:00 UTC so it never crosses midnight by accident.
function atNoonUtc() { const d = new Date(realNow()); clock = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 12) - realNow(); }
let ip = 0;
async function call(db, wallet, method, pathname, body, extraEnv = {}, fixedIp) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": fixedIp || ("10.7." + (++ip % 250) + "." + ((ip >> 8) % 250)) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const env = { DB: db, PLAYER_SESSION_SECRET: SECRET, KLV_FEE_WALLET: FEE, KLV_MIN_PRICE_UNITS: "10000000", ...extraEnv };
  const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, data: await r.json() };
}
const upload = (db, w, progress, baseVersion = 0, env) => call(db, w, "PUT", "/api/player/progress", { progress, baseVersion }, env);
const create = (db, w, giveItem, giveAmount, wantItem, wantAmount, env) => call(db, w, "POST", "/api/player/market/create", { giveItem, giveAmount, wantItem, wantAmount }, env);
const accept = (db, w, offerId, env) => call(db, w, "POST", "/api/player/market/accept", { offerId }, env);
const cancel = (db, w, offerId, env) => call(db, w, "POST", "/api/player/market/cancel", { offerId }, env);
const klvCreate = (db, w, giveItem, giveAmount, priceKlv, env) => call(db, w, "POST", "/api/player/klv-market/create", { giveItem, giveAmount, priceKlv }, env);
const klvReserve = (db, w, offerId, env) => call(db, w, "POST", "/api/player/klv-market/reserve", { offerId }, env);
const mine = (db, w, env, fixedIp) => call(db, w, "POST", "/api/player/mine", {}, env, fixedIp);
const OPEN = { MARKET_MIN_MINE_DAYS: "0" }; // isolates the starter lock from the days rule

// ---------- starter items ----------
test("multi-wallet funnel (audit H1): fresh wallets cannot move their starter items to a main wallet", async () => {
  const db = makeDb();
  seed(db, MAIN, { miners: { copper: 50, stone: 0 }, days: 5, actions: 100 });
  for (let i = 0; i < 5; i++) {
    const w = alt(i);
    assert.equal((await upload(db, w, P(STARTER))).status, 200);
    // Default rules: a wallet made now has no verified mining days.
    const r1 = await create(db, w, "stone", 300, "copper", 1);
    assert.equal(r1.status, 403); assert.equal(r1.data.notEligible, true);
    // Even if the days rule were off, starter items cannot be offered.
    const r2 = await create(db, w, "stone", 300, "copper", 1, OPEN);
    assert.equal(r2.status, 409); assert.equal(r2.data.starterLocked, true);
    for (const item of ["stone", "copper", "iron", "crystal"]) assert.equal((await create(db, w, item, 1, item === "stone" ? "copper" : "stone", 1, OPEN)).status, 409);
  }
  assert.equal(prog(db, MAIN).miners.stone, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM market_offers").get().n, 0);
  assert.equal(risks(db, "new_wallet").length, 5);
  assert.ok(risks(db, "starter_items_blocked").length >= 5);
  assert.ok(risks(db, "market_not_eligible").length >= 5);
});

test("starter items cannot be sold for KLV either", async () => {
  const db = makeDb();
  const w = alt(1);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  const r = await klvCreate(db, w, "stone", 300, "10", OPEN);
  assert.equal(r.status, 409); assert.equal(r.data.starterLocked, true);
  assert.equal((await klvCreate(db, w, "stone", 300, "10")).status, 403);
});

test("starter items cannot be used to pay for someone else's offer", async () => {
  const db = makeDb();
  seed(db, MAIN, { miners: { stone: 500 }, days: 5 });
  const offer = await create(db, MAIN, "stone", 500, "copper", 1, OPEN);
  assert.equal(offer.status, 200);
  const w = alt(2);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  const r = await accept(db, w, offer.data.result.offerId, OPEN);
  assert.equal(r.status, 409); assert.equal(r.data.starterLocked, true);
  assert.equal(prog(db, w).miners.copper, 200);
  assert.equal(prog(db, MAIN).miners.copper, 0);
});

test("items earned by playing are tradeable; starter items stay locked; mixed amounts split correctly", async () => {
  const db = makeDb();
  const w = alt(3);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  // Give the wallet verified days the honest way is slow; set them directly (server-only field).
  const p = prog(db, w); p.miningStats.days = 3;
  db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), w);
  for (let i = 0; i < 20; i++) assert.equal((await mine(db, w)).status, 200);
  const now = prog(db, w);
  const earned = now.miners.stone - 300;
  assert.ok(earned > 0);
  assert.equal(now.locked.stone, 300);
  assert.equal((await create(db, w, "stone", earned + 1, "copper", 1)).status, 409);
  assert.equal((await create(db, w, "stone", earned, "copper", 1)).status, 200);
});

test("a starter chest gives starter crystals; a chest won in battle gives tradeable crystals", async () => {
  const db = makeDb();
  const w = alt(4);
  assert.equal((await upload(db, w, P({ chests: { common: 1 } }))).status, 200);
  const open1 = await call(db, w, "POST", "/api/player/chest/open", { type: "common" });
  assert.equal(open1.status, 200); assert.equal(open1.data.result.starter, true);
  let p = prog(db, w);
  assert.equal(p.locked.crystal, p.miners.crystal);
  assert.equal(p.locked.chests.common, 0);
  // Win a battle: +5 crystals and a common chest that are NOT starter items.
  assert.equal((await call(db, w, "POST", "/api/player/battle/start", {})).status, 200);
  clock += 6000;
  assert.equal((await call(db, w, "POST", "/api/player/battle/win", {})).status, 200);
  const before = prog(db, w).locked.crystal;
  const open2 = await call(db, w, "POST", "/api/player/chest/open", { type: "common" });
  assert.equal(open2.data.result.starter, false);
  p = prog(db, w);
  assert.equal(p.locked.crystal, before);
  assert.ok(p.miners.crystal - p.locked.crystal >= 5 + 4);
});

test("game spending uses starter items first (training, forge), so players are not penalised", async () => {
  const db = makeDb();
  const w = alt(5);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  // Hero level 1 -> 2 costs 40 stone and 20 copper.
  assert.equal((await call(db, w, "POST", "/api/player/hero/upgrade", { hero: "Zarion" })).status, 200);
  const p = prog(db, w);
  assert.equal(p.miners.stone, 260); assert.equal(p.locked.stone, 260);
  assert.equal(p.miners.copper, 180); assert.equal(p.locked.copper, 180);
});

test("a progress upload can never unlock starter items (and spending through an upload shrinks the lock)", async () => {
  const db = makeDb();
  const w = alt(6);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  const fake = prog(db, w);
  fake.locked = { stone: 0, copper: 0, iron: 0, crystal: 0, chests: { common: 0, rare: 0, epic: 0, legendary: 0 } };
  fake.miners.stone = 250; // spends 50 stone
  assert.equal((await upload(db, w, fake, ver(db, w))).status, 200);
  const p = prog(db, w);
  assert.equal(p.locked.copper, 200);
  assert.equal(p.locked.stone, 250);
  assert.equal(p.locked.chests.rare, 5);
});

test("wallets that existed before this change keep everything tradeable", async () => {
  const db = makeDb();
  seed(db, MAIN, { miners: { stone: 300 }, days: 5 });
  assert.equal((await create(db, MAIN, "stone", 300, "copper", 1)).status, 200);
});

// ---------- verified mining days to trade ----------
test("trading needs 3 verified mining days: create, accept and KLV reserve are refused before; cancel always works", async () => {
  const db = makeDb();
  seed(db, MAIN, { miners: { stone: 100, copper: 10 }, days: 5 });
  const young = alt(7);
  seed(db, young, { miners: { stone: 100, copper: 10 }, days: 2 });
  const offer = await create(db, MAIN, "stone", 10, "copper", 1);
  assert.equal(offer.status, 200);
  assert.equal((await create(db, young, "stone", 10, "copper", 1)).status, 403);
  assert.equal((await accept(db, young, offer.data.result.offerId)).status, 403);
  const k = await klvCreate(db, MAIN, "stone", 10, "10");
  assert.equal(k.status, 200);
  assert.equal((await klvReserve(db, young, k.data.result.offerId)).status, 403);
  assert.equal((await klvCreate(db, young, "stone", 10, "10")).status, 403);
  // On day 3 the same wallet can trade.
  const p = prog(db, young); p.miningStats.days = 3;
  db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), young);
  assert.equal((await accept(db, young, offer.data.result.offerId)).status, 200);
  // A seller whose days were lowered can still take their own items back.
  const o2 = await create(db, MAIN, "stone", 5, "copper", 1);
  const m = prog(db, MAIN); m.miningStats.days = 0;
  db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(m), MAIN);
  assert.equal((await cancel(db, MAIN, o2.data.result.offerId)).status, 200);
});

// ---------- daily mining limit ----------
test("500 active mining actions per wallet per day, counted by the server; a new session (another device) does not reset it", async () => {
  atNoonUtc();
  const db = makeDb();
  const w = alt(8);
  seed(db, w, { days: 3 });
  for (let i = 0; i < 500; i++) assert.equal((await mine(db, w)).status, 200, "mine " + (i + 1));
  const over = await mine(db, w);
  assert.equal(over.status, 429); assert.equal(over.data.limitReached, true);
  // A different device = a new signed session for the same wallet: still blocked.
  assert.equal((await mine(db, w)).status, 429);
  assert.equal(prog(db, w).daily.mineActions, 500);
  assert.equal(risks(db, "mining_daily_limit").length, 1);
  // A progress upload cannot lower the counter.
  const fake = prog(db, w); fake.daily.mineActions = 0;
  await upload(db, w, fake, ver(db, w));
  assert.equal((await mine(db, w)).status, 429);
  // Next UTC day: open again.
  clock += 24 * 3600 * 1000;
  assert.equal((await mine(db, w)).status, 200);
});

test("the mining limit is set only on the server (ACTIVE_MINING_DAILY_LIMIT); a bad value falls back to 500", async () => {
  const db = makeDb();
  const w = alt(9);
  seed(db, w);
  const env = { ACTIVE_MINING_DAILY_LIMIT: "3" };
  for (let i = 0; i < 3; i++) assert.equal((await mine(db, w, env)).status, 200);
  assert.equal((await mine(db, w, env)).status, 429);
  const w2 = alt(10);
  seed(db, w2);
  for (let i = 0; i < 4; i++) assert.equal((await mine(db, w2, { ACTIVE_MINING_DAILY_LIMIT: "-1" })).status, 200);
});

// ---------- battle rewards ----------
test("battle rewards: 50 rewarded wins per day; further wins give no crystals, chests or XP", async () => {
  atNoonUtc();
  const db = makeDb();
  const w = alt(11);
  seed(db, w);
  const battle = async () => {
    assert.equal((await call(db, w, "POST", "/api/player/battle/start", {})).status, 200);
    clock += 5100;
    return call(db, w, "POST", "/api/player/battle/win", {});
  };
  for (let i = 0; i < 50; i++) assert.equal((await battle()).data.result.crystals, 5);
  const before = prog(db, w);
  const r = await battle();
  assert.equal(r.data.result.dailyLimitReached, true);
  const after = prog(db, w);
  assert.equal(after.miners.crystal, before.miners.crystal);
  assert.equal(after.chests.common, before.chests.common);
  assert.equal(after.wins, before.wins + 1);
  assert.equal(risks(db, "battle_reward_limit").length, 1);
  clock += 24 * 3600 * 1000;
  assert.equal((await battle()).data.result.crystals, 5);
});

// ---------- detection ----------
test("lopsided trades are logged for review (not blocked)", async () => {
  const db = makeDb();
  seed(db, MAIN, { miners: { copper: 5 }, days: 5 });
  const s = alt(12);
  seed(db, s, { miners: { stone: 300 }, days: 5 });
  const o = await create(db, s, "stone", 300, "copper", 1);
  assert.equal((await accept(db, MAIN, o.data.result.offerId)).status, 200);
  const r = risks(db, "lopsided_trade");
  assert.equal(r.length, 1);
  assert.match(r[0].detail, new RegExp(s));
  assert.equal(r[0].wallet, MAIN);
  assert.ok(r[0].ip_hash && r[0].ip_hash.length === 64);
});

test("without migration 0007 every protection still works and nothing breaks", async () => {
  const db = makeDb({ riskTable: false });
  const w = alt(13);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  assert.equal((await create(db, w, "stone", 1, "copper", 1, OPEN)).status, 409);
  assert.equal((await create(db, w, "stone", 1, "copper", 1)).status, 403);
});

test("players who already played before this change keep market access (30+ mining actions); others wait for 3 verified days", async () => {
  const db = makeDb();
  const veteran = alt(14), light = alt(15);
  // Stored before this change: no starter-lock record, days counted from the old data (1).
  seed(db, veteran, { miners: { stone: 50 }, actions: 400, days: 1 });
  seed(db, light, { miners: { stone: 50 }, actions: 5, days: 1 });
  assert.equal((await create(db, veteran, "stone", 10, "copper", 1)).status, 200);
  assert.equal((await create(db, light, "stone", 10, "copper", 1)).status, 403);
  // The decision is kept by the server: an upload cannot grant it.
  const fake = prog(db, light); fake.marketGrandfathered = true;
  await upload(db, light, fake, ver(db, light));
  assert.equal((await create(db, light, "stone", 10, "copper", 1)).status, 403);
  assert.equal(prog(db, veteran).marketGrandfathered, true);
});

test("a brand-new wallet is never grandfathered, whatever its first upload claims", async () => {
  const db = makeDb();
  const w = alt(16);
  const claim = P({ miners: { stone: 50 }, actions: 999, days: 9 }); claim.marketGrandfathered = true;
  assert.equal((await upload(db, w, claim)).status, 200);
  const p = prog(db, w);
  assert.equal(p.marketGrandfathered, false);
  assert.equal(p.miningStats.days, 0);
  assert.equal((await create(db, w, "stone", 1, "copper", 1)).status, 403);
});

// ---------- attempts to unlock starter items indirectly ----------
test("exploit attempt: parking starter items in the old local offer list and taking them back does not unlock them", async () => {
  const db = makeDb();
  const w = alt(17);
  assert.equal((await upload(db, w, P(STARTER))).status, 200);
  // Step 1: move 300 stone from the inventory into the old (local) offer list.
  const a = prog(db, w);
  a.miners.stone = 0;
  a.marketOffers = [{ id: "x1", material: "stone", quantity: 300, price: 1 }];
  assert.equal((await upload(db, w, a, ver(db, w))).status, 200);
  // Step 2: remove the local offer and put the 300 stone back in the inventory.
  const b = prog(db, w);
  b.miners.stone = 300;
  b.marketOffers = [];
  assert.equal((await upload(db, w, b, ver(db, w))).status, 200);
  const p = prog(db, w);
  assert.equal(p.miners.stone, 300);
  assert.equal(p.locked.stone, 300, "the lock must survive the round trip");
  assert.equal((await create(db, w, "stone", 1, "copper", 1, OPEN)).status, 409);
});

test("exploit attempt: a first upload that claims its items are already unlocked is still locked", async () => {
  const db = makeDb();
  const w = alt(18);
  const claim = P(STARTER);
  claim.locked = { stone: 0, copper: 0, iron: 0, crystal: 0, chests: { common: 0, rare: 0, epic: 0, legendary: 0 } };
  assert.equal((await upload(db, w, claim)).status, 200);
  const p = prog(db, w);
  assert.deepEqual([p.locked.stone, p.locked.copper, p.locked.iron, p.locked.crystal, p.locked.chests.common], [300, 200, 100, 100, 5]);
});

test("exploit attempt: crystals from starter chests cannot pay for an offer", async () => {
  const db = makeDb();
  seed(db, MAIN, { miners: { stone: 100 }, days: 5 });
  const offer = await create(db, MAIN, "stone", 100, "crystal", 1, OPEN);
  const w = alt(19);
  assert.equal((await upload(db, w, P({ chests: { rare: 3 } }))).status, 200);
  for (let i = 0; i < 3; i++) assert.equal((await call(db, w, "POST", "/api/player/chest/open", { type: "rare" })).status, 200);
  assert.ok(prog(db, w).miners.crystal >= 30);
  const r = await accept(db, w, offer.data.result.offerId, OPEN);
  assert.equal(r.status, 409); assert.equal(r.data.starterLocked, true);
});

test("exploit attempt: many simultaneous offers cannot sell more than the tradeable part", async () => {
  const db = makeDb();
  const w = alt(20);
  seed(db, w, { miners: { stone: 305 }, days: 5 });
  const p = prog(db, w); p.locked = { stone: 300, copper: 0, iron: 0, crystal: 0, chests: { common: 0, rare: 0, epic: 0, legendary: 0 } };
  db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), w);
  const results = await Promise.all(Array.from({ length: 10 }, () => create(db, w, "stone", 5, "copper", 1)));
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.equal(prog(db, w).miners.stone, 300);
  assert.equal(prog(db, w).locked.stone, 300);
});

test("current players lose nothing: an old open offer can still be cancelled or bought, and their items stay tradeable", async () => {
  const db = makeDb();
  const old = alt(21);
  // A light player from before the change (under 30 mining actions): no market access for new moves...
  seed(db, old, { miners: { stone: 120, copper: 4 }, actions: 5, days: 1 });
  // ...but an offer they opened earlier is still theirs.
  db.sqlite.exec("CREATE TABLE IF NOT EXISTS market_offers (id INTEGER PRIMARY KEY AUTOINCREMENT, seller_wallet TEXT NOT NULL, give_item TEXT NOT NULL, give_amount INTEGER NOT NULL, want_item TEXT NOT NULL, want_amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', buyer_wallet TEXT, fee INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, closed_at TEXT)");
  db.sqlite.prepare("INSERT INTO market_offers (seller_wallet, give_item, give_amount, want_item, want_amount) VALUES (?, 'stone', 20, 'copper', 2)").run(old);
  db.sqlite.prepare("INSERT INTO market_offers (seller_wallet, give_item, give_amount, want_item, want_amount) VALUES (?, 'stone', 10, 'copper', 1)").run(old);
  assert.equal((await cancel(db, old, 1)).status, 200);
  assert.equal(prog(db, old).miners.stone, 140);
  seed(db, MAIN, { miners: { copper: 5 }, days: 5 });
  assert.equal((await accept(db, MAIN, 2)).status, 200);
  assert.equal(prog(db, old).miners.copper, 5); // seller paid as before
  const p = prog(db, old);
  assert.equal(p.locked.stone, 0); assert.equal(p.locked.copper, 0);
  // Nothing they own was removed or locked by the change.
  assert.equal(p.miners.stone, 140);
});
