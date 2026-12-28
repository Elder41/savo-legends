// SAVO Lucky Wheel tests: the game Worker (spins, budgets, history, automatic payouts) wired to the
// real reward signer and a simulated Klever blockchain. Tables come from migration 0004.
//   node --test worker/tests/wheel.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import signerWorker, { RewardSigner } from "../../signer/index.js";
import { KleverSim, MemoryStorage, newKeypair, randomAddress, API, NODE } from "./helpers/klever-sim.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const MIGRATION = readFileSync(path.join(here, "..", "migrations", "0004_lucky_wheel.sql"), "utf8");
const SECRET = "test-secret-not-used-in-production";
const TOKEN = "s".repeat(48);
const SAVO = "SAVO-3EX7";

function makeDb({ wheelTables = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  if (wheelTables) sqlite.exec(MIGRATION);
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
function P(actions = 100, days = 5) {
  return { level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, pickaxeCount: 0 }, miningStats: { actions, total: 0, days }, battleStartedAt: 0, marketOffers: [] };
}
function seed(db, wallet, actions = 100, days = 5) {
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(wallet, JSON.stringify(P(actions, days)));
}
const progressOf = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json);
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}

// ---- time and randomness under test control ----
const realNow = Date.now;
// Daily pools follow UTC days: every setup starts the clock at 12:00 UTC, so running the tests close
// to midnight cannot split one test across two days.
const NOON = (() => { const d = new Date(realNow()); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 12) - realNow(); })();
let clock = NOON;
Date.now = () => realNow() + clock;
// Forces the next prize draws: a queue of slice keys. Only the 4-byte draws are affected (ids stay random).
const forced = [];
let slicesForForce = null;
const realRandom = crypto.getRandomValues.bind(crypto);
crypto.getRandomValues = (arr) => {
  if (arr instanceof Uint32Array && arr.length === 1 && forced.length && slicesForForce) {
    const key = forced.shift();
    const total = slicesForForce.reduce((a, s) => a + s.chance, 0);
    let start = 0;
    for (const s of slicesForForce) { if (s.key === key) break; start += s.chance; }
    arr[0] = Math.floor(((start + slicesForForce.find(s => s.key === key).chance / 2) / total) * 4294967296);
    return arr;
  }
  return realRandom(arr);
};

// ---- a full setup: game Worker + signer + simulated chain ----
async function setup(extraEnv = {}, signerEnvExtra = {}, opts = {}) {
  clock = NOON;
  forced.length = 0;
  const sim = new KleverSim();
  const restore = sim.install();
  const kp = await newKeypair();
  sim.fund(kp.address, SAVO, 10000 * 1000);
  sim.fund(kp.address, "KLV", 5000 * 1000000);
  const signerEnv = { REWARD_WALLET_ADDRESS: kp.address, REWARD_WALLET_PRIVATE_KEY: kp.privateKeyHex, KLEVER_API: API, KLEVER_NODE: NODE, SIGNER_SHARED_SECRET: TOKEN, ...signerEnvExtra };
  const signer = new RewardSigner({ storage: new MemoryStorage() }, signerEnv);
  signerEnv.REWARD_SIGNER = { idFromName: () => "x", get: () => signer };
  let signerCalls = 0;
  const binding = { fetch: async (url, init) => { signerCalls++; return signerWorker.fetch(new Request(url, init), signerEnv); } };
  const db = makeDb(opts);
  const env = {
    DB: db, PLAYER_SESSION_SECRET: SECRET, KLEVER_API: API,
    WHEEL_ENABLED: "true", WHEEL_REWARDS_WALLET: kp.address, WHEEL_PAYOUTS_ENABLED: "true",
    REWARD_SIGNER: binding, SIGNER_SHARED_SECRET: TOKEN, WHEEL_PAYOUT_POLL_MS: "1",
    ...extraEnv
  };
  let ip = 0;
  const call = async (wallet, method, pathname, body, envOverride) => {
    const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.9." + (++ip % 250) + "." + (ip >> 8) };
    if (wallet) headers.Authorization = "Bearer " + await token(wallet);
    const pending = [];
    const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      envOverride || env, { waitUntil: p => pending.push(p) });
    const data = await r.json();
    return { status: r.status, data, pending };
  };
  const status = (wallet) => call(wallet, "GET", "/api/wheel/status");
  // quiet: spin without starting the background payout (to look at the state before any payment).
  const spin = async (wallet, force, { quiet = false } = {}) => {
    if (force) { slicesForForce = (await status(wallet)).data.slices; forced.push(force); }
    const r = await call(wallet, "POST", "/api/player/wheel/spin", {}, quiet ? { ...env, WHEEL_PAYOUTS_ENABLED: "false" } : undefined);
    await Promise.all(r.pending); // background payouts started by the spin
    return r;
  };
  const cron = async (e = env) => { const pending = []; await worker.scheduled({}, e, { waitUntil: p => pending.push(p) }); await Promise.all(pending); };
  const payouts = () => db.sqlite.prepare("SELECT * FROM wheel_payouts ORDER BY created_at, id").all();
  const player = () => { const w = randomAddress(); seed(db, w); return w; };
  return { sim, restore, kp, env, db, signer, binding, call, status, spin, cron, payouts, player, signerEnv, get signerCalls() { return signerCalls; } };
}

// ---------- off by default ----------
test("with no configuration the wheel is closed, touches no table, and the cron does nothing", async () => {
  const t = await setup({ WHEEL_ENABLED: undefined, WHEEL_PAYOUTS_ENABLED: undefined }, {}, { wheelTables: false });
  try {
    const w = randomAddress(); seed(t.db, w);
    assert.deepEqual((await t.status(w)).data, { ok: true, open: false });
    assert.equal((await t.spin(w)).status, 503);
    await t.cron();
    assert.equal(t.signerCalls, 0);
    assert.equal(t.sim.broadcasts, 0);
  } finally { t.restore(); }
});

test("enabled but migration 0004 not applied: closed, no error", async () => {
  const t = await setup({}, {}, { wheelTables: false });
  try {
    const w = randomAddress(); seed(t.db, w);
    assert.equal((await t.status(w)).data.open, false);
    assert.equal((await t.spin(w)).status, 503);
    await t.cron();
    assert.equal(t.signerCalls, 0);
  } finally { t.restore(); }
});

test("test mode: only WHEEL_TEST_WALLETS can see and spin the wheel", async () => {
  const tester = randomAddress();
  const t = await setup({ WHEEL_ENABLED: undefined, WHEEL_TEST_WALLETS: tester });
  try {
    seed(t.db, tester);
    const other = t.player();
    assert.equal((await t.status(other)).data.open, false);
    assert.equal((await t.spin(other)).status, 503);
    assert.equal((await t.status(tester)).data.testMode, true);
    assert.equal((await t.spin(tester)).status, 200);
  } finally { t.restore(); }
});

// ---------- spins ----------
test("published odds: SAVO and game slices only (KLV and NFT are off), adding up to 100%", async () => {
  const t = await setup();
  try {
    const s = (await t.status(t.player())).data;
    assert.deepEqual(s.slices.map(x => x.key), ["crystals_5", "savo_10", "chest_common", "stone_25", "savo_25", "pickaxes_3", "chest_rare", "savo_100"]);
    assert.equal(Math.round(s.slices.reduce((a, x) => a + x.chance, 0)), 100);
    assert.equal(s.pools.savo.total, "1000");
    assert.equal(s.pools.klv, null);
    assert.equal(s.pools.nft, null);
  } finally { t.restore(); }
});

test("one spin per day: a second spin, 50 simultaneous spins and a spin 23 hours later are all refused", async () => {
  const t = await setup();
  try {
    const w = t.player();
    const results = await Promise.all(Array.from({ length: 50 }, () => t.call(w, "POST", "/api/player/wheel/spin", {})));
    assert.equal(results.filter(r => r.status === 200).length, 1);
    assert.ok(results.filter(r => r.status !== 200).every(r => r.data.alreadySpun || r.status === 409 || r.status === 429));
    assert.equal(t.db.sqlite.prepare("SELECT COUNT(*) AS n FROM wheel_spins WHERE wallet = ?").get(w).n, 1);
    clock += 23 * 3600 * 1000;
    const again = await t.spin(w);
    assert.equal(again.status, 409);
    assert.equal(again.data.alreadySpun, true);
    clock += 25 * 3600 * 1000;
    assert.equal((await t.spin(w)).status, 200);
  } finally { t.restore(); }
});

test("nothing the phone sends can choose the prize", async () => {
  const t = await setup();
  try {
    const w = t.player();
    const r = await t.call(w, "POST", "/api/player/wheel/spin", { prize: "savo_100", slice: 9, kind: "savo", units: 999999, wallet: randomAddress() });
    assert.equal(r.status, 200);
    const row = t.db.sqlite.prepare("SELECT * FROM wheel_spins").get();
    assert.equal(row.wallet, w);
    assert.ok(row.units <= 100000);
  } finally { t.restore(); }
});

test("game prizes go straight into the progress, in the same atomic write as the spin", async () => {
  const t = await setup();
  try {
    const cases = [["crystals_5", p => p.miners.crystal === 5], ["stone_25", p => p.miners.stone === 25], ["pickaxes_3", p => p.miners.pickaxeCount === 3],
      ["chest_common", p => p.chests.common === 1], ["chest_rare", p => p.chests.rare === 1]];
    for (const [key, check] of cases) {
      const w = t.player();
      const r = await t.spin(w, key);
      assert.equal(r.data.result.slice, key);
      assert.equal(r.data.result.kind, "game");
      assert.ok(check(progressOf(t.db, w)), key);
    }
    assert.equal(t.payouts().length, 0);
  } finally { t.restore(); }
});

// ---------- SAVO payouts ----------
test("a SAVO prize is paid automatically to the winner's wallet, with the hash in the history", async () => {
  const t = await setup();
  try {
    const w = t.player();
    const r = await t.spin(w, "savo_25");
    assert.equal(r.data.result.kind, "savo");
    assert.equal(r.data.result.payout.automatic, true);
    await t.cron();
    assert.equal(t.sim.received(w, SAVO), 25000);
    const p = t.payouts()[0];
    assert.equal(p.status, "paid");
    assert.match(p.tx_hash, /^[0-9a-f]{64}$/);
    assert.equal(t.db.sqlite.prepare("SELECT status FROM wheel_payout_txs WHERE tx_hash = ?").get(p.tx_hash).status, "success");
    assert.equal(t.db.sqlite.prepare("SELECT source FROM used_payments WHERE tx_hash = ?").get(p.tx_hash).source, "wheel_payout");
    const h = (await t.status(w)).data.me.history[0];
    assert.equal(h.payout.status, "paid");
    assert.equal(h.payout.amount, "25");
    assert.equal(h.payout.txHash, p.tx_hash);
    assert.equal(h.payout.explorer, "https://kleverscan.org/transaction/" + p.tx_hash);
  } finally { t.restore(); }
});

test("the 1,000 SAVO daily pool is never exceeded, even with 200 players spinning at the same time", async () => {
  const t = await setup();
  try {
    const players = Array.from({ length: 200 }, () => t.player());
    slicesForForce = (await t.status(players[0])).data.slices;
    for (let i = 0; i < players.length; i++) forced.push("savo_100");
    const results = await Promise.all(players.map(w => t.call(w, "POST", "/api/player/wheel/spin", {})));
    await Promise.all(results.flatMap(r => r.pending));
    assert.ok(results.every(r => r.status === 200), JSON.stringify(results.find(r => r.status !== 200)));
    const savo = t.db.sqlite.prepare("SELECT COALESCE(SUM(units), 0) AS u, COUNT(*) AS n FROM wheel_spins WHERE prize_kind = 'savo'").get();
    assert.equal(savo.u, 1000 * 1000);
    assert.equal(savo.n, 10);
    const fallbacks = results.filter(r => r.data.result.kind === "game");
    assert.equal(fallbacks.length, 190);
    assert.ok(fallbacks.every(r => r.data.result.note === "Today's SAVO pool is used up."));
    for (let i = 0; i < 6; i++) await t.cron();
    assert.equal(t.sim.transfers.filter(x => x.assetId === SAVO).reduce((s, x) => s + x.amount, 0), 1000 * 1000);
    assert.equal((await t.status(players[0])).data.pools.savo.left, "0");
    // A new day opens a new pool.
    clock += 25 * 3600 * 1000;
    forced.push("savo_10");
    slicesForForce = (await t.status(players[0])).data.slices;
    assert.equal((await t.spin(players[0])).data.result.kind, "savo");
  } finally { t.restore(); }
});

test("on-chain prizes unlock only after the minimum mining actions (anti multi-wallet)", async () => {
  const t = await setup();
  try {
    const fresh = randomAddress(); seed(t.db, fresh, 3);
    const r = await t.spin(fresh, "savo_100");
    assert.equal(r.data.result.kind, "game");
    assert.match(r.data.result.note, /unlock after 50 mining actions on at least 3 different days/);
    assert.equal(progressOf(t.db, fresh).miners.crystal, 25);
    assert.equal(t.payouts().length, 0);
  } finally { t.restore(); }
});

test("a farming wallet with many mining actions on only 1-2 days gets no on-chain prize", async () => {
  const t = await setup();
  try {
    const farm = randomAddress(); seed(t.db, farm, 500, 2);
    const st = await t.status(farm);
    assert.equal(st.data.me.onchainPrizesUnlocked, false);
    assert.equal(st.data.me.mineDays, 2);
    assert.equal(st.data.rules.minMineDays, 3);
    const r = await t.spin(farm, "savo_100");
    assert.equal(r.data.result.kind, "game");
    assert.match(r.data.result.note, /3 different days/);
    assert.equal(t.payouts().length, 0);
    // A real player on day 3 is unlocked.
    const real = randomAddress(); seed(t.db, real, 60, 3);
    assert.equal((await t.status(real)).data.me.onchainPrizesUnlocked, true);
    assert.equal((await t.spin(real, "savo_10", { quiet: true })).data.result.kind, "savo");
  } finally { t.restore(); }
});

test("WHEEL_MIN_MINE_DAYS can be changed by the owner", async () => {
  const t = await setup({ WHEEL_MIN_MINE_DAYS: "1" });
  try {
    const w = randomAddress(); seed(t.db, w, 60, 1);
    assert.equal((await t.status(w)).data.me.onchainPrizesUnlocked, true);
  } finally { t.restore(); }
});

test("lost answers, failed transactions and many runners at once: every prize is paid exactly once", async () => {
  const t = await setup();
  try {
    const players = Array.from({ length: 12 }, () => t.player());
    slicesForForce = (await t.status(players[0])).data.slices;
    for (const w of players) await t.spin(w, "savo_10", { quiet: true });
    t.sim.loseNextResponse = true;
    t.sim.failNext = true;
    t.sim.indexLag = 2;
    // Five cron runs and five post-spin runs racing each other.
    await Promise.all(Array.from({ length: 10 }, () => t.cron()));
    for (let i = 0; i < 20 && t.payouts().some(p => p.status !== "paid"); i++) { t.sim.indexLag = 0; await t.cron(); }
    for (const w of players) assert.equal(t.sim.received(w, SAVO), 10000, w);
    assert.equal(t.sim.transfers.length, players.length);
    assert.ok(t.payouts().every(p => p.status === "paid"));
    const hashes = t.payouts().map(p => p.tx_hash);
    assert.equal(new Set(hashes).size, hashes.length);
  } finally { t.restore(); }
});

test("rewards wallet out of SAVO: prizes wait, nothing is lost, and they are paid after a refill", async () => {
  const t = await setup();
  try {
    t.sim.accounts.get(t.kp.address).assets[SAVO] = 0;
    const w = t.player();
    await t.spin(w, "savo_25");
    await t.cron();
    assert.equal(t.payouts()[0].status, "waiting");
    assert.match(t.payouts()[0].last_error, /insufficient_funds/);
    assert.equal((await t.status(w)).data.me.history[0].payout.status, "pending");
    t.sim.fund(t.kp.address, SAVO, 100 * 1000); // the owner refills
    await t.cron();
    assert.equal(t.payouts()[0].status, "paid");
    assert.equal(t.sim.received(w, SAVO), 25000);
  } finally { t.restore(); }
});

test("emergency stops: WHEEL_PAYOUTS_ENABLED off, SIGNER_PAUSED, and the breaker after a refusal", async () => {
  const t = await setup();
  try {
    const w = t.player();
    await t.spin(w, "savo_10", { quiet: true });
    await t.cron({ ...t.env, WHEEL_PAYOUTS_ENABLED: "false" });
    await t.cron({ ...t.env, SIGNER_SHARED_SECRET: "short" });
    assert.equal(t.sim.transfers.length, 0);
    t.signerEnv.SIGNER_PAUSED = "true";
    await t.cron();
    assert.equal(t.payouts()[0].status, "waiting");
    t.signerEnv.SIGNER_PAUSED = "";
    await t.cron();
    assert.equal(t.payouts()[0].status, "paid");
    // The signer refuses a payout (here: its own per-payout limit is lower than the prize):
    // the payout goes to review and ALL payouts pause for 24 hours.
    t.signerEnv.SIGNER_SAVO_MAX_PER_PAYOUT_UNITS = "5000";
    const a = t.player(), b = t.player();
    await t.spin(a, "savo_10", { quiet: true });
    await t.spin(b, "savo_10", { quiet: true });
    await t.cron();
    // Same second: the runner takes them in id order. The first one is refused; the other must wait.
    const byW = w => t.payouts().find(p => p.wallet === w);
    const [first, second] = [byW(a), byW(b)].sort((x, y) => x.id < y.id ? -1 : 1);
    assert.equal(first.status, "review");
    assert.equal(second.status, "queued");
    assert.equal((await t.status(a)).data.payouts.paused, true);
    t.signerEnv.SIGNER_SAVO_MAX_PER_PAYOUT_UNITS = "";
    await t.cron();
    assert.equal(t.payouts().find(p => p.id === second.id).status, "queued"); // still paused by the breaker
  } finally { t.restore(); }
});

test("a confirmed transaction that does not match the prize is never marked paid (independent check)", async () => {
  const t = await setup();
  try {
    const w = t.player();
    await t.spin(w, "savo_10", { quiet: true });
    // The game's view of the rewards wallet differs from the signer's: the on-chain sender won't match.
    await t.cron({ ...t.env, WHEEL_REWARDS_WALLET: randomAddress() });
    assert.equal(t.payouts()[0].status, "review");
    assert.notEqual((await t.db.prepare("SELECT expires_at FROM wheel_state WHERE key = 'breaker'").first()), null);
  } finally { t.restore(); }
});

// ---------- KLV ----------
test("KLV prizes: shown only when configured, separate daily budget, paid automatically", async () => {
  const t = await setup(
    { WHEEL_KLV_PRIZE_UNITS: String(20 * 1000000), WHEEL_KLV_DAILY_POOL_UNITS: String(40 * 1000000) },
    { SIGNER_KLV_MAX_PER_PAYOUT_UNITS: String(20 * 1000000), SIGNER_KLV_DAILY_CAP_UNITS: String(40 * 1000000), SIGNER_KLV_PER_WALLET_DAY_UNITS: String(20 * 1000000) }
  );
  try {
    const s = (await t.status(t.player())).data;
    const klv = s.slices.find(x => x.key === "klv");
    assert.equal(klv.label, "20 KLV");
    assert.equal(s.pools.klv.total, "40");
    const ws = [t.player(), t.player(), t.player()];
    const r = [];
    for (const w of ws) r.push(await t.spin(w, "klv"));
    assert.deepEqual(r.map(x => x.data.result.kind), ["klv", "klv", "game"]);
    assert.equal(r[2].data.result.note, "Today's KLV pool is used up.");
    for (let i = 0; i < 3; i++) await t.cron();
    assert.equal(t.sim.received(ws[0], "KLV"), 20 * 1000000);
    assert.equal(t.sim.received(ws[1], "KLV"), 20 * 1000000);
    assert.equal(t.sim.received(ws[2], "KLV"), 0);
    // SAVO is a separate budget.
    assert.equal((await t.spin(t.player(), "savo_100")).data.result.kind, "savo");
  } finally { t.restore(); }
});

// The values really published in wrangler.toml, with the signer limits proposed for them.
const LIVE_KLV = Object.fromEntries([...readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8").matchAll(/^(WHEEL_KLV_\w+) = "(\d+)"/gm)].map(m => [m[1], m[2]]));
const LIVE_SIGNER = { SIGNER_KLV_MAX_PER_PAYOUT_UNITS: "100000000", SIGNER_KLV_DAILY_CAP_UNITS: "2200000000", SIGNER_KLV_PER_WALLET_DAY_UNITS: "200000000" };
test("published KLV prize: 100 KLV each, exactly 20 winners a day, all paid, then crystals until the next day", async () => {
  const t = await setup(LIVE_KLV, LIVE_SIGNER);
  try {
    const ws = [];
    for (let i = 0; i < 21; i++) { const w = t.player(); ws.push(w); const r = await t.spin(w, "klv"); assert.equal(r.data.result.kind, i < 20 ? "klv" : "game", "winner " + (i + 1)); }
    for (let i = 0; i < 25; i++) await t.cron();
    assert.deepEqual(ws.map(w => t.sim.received(w, "KLV") / 1e6), [...Array(20).fill(100), 0]);
    const s = (await t.status(t.player())).data;
    assert.deepEqual([s.pools.klv.total, s.pools.klv.used, s.pools.klv.left], ["2000", "2000", "0"]);
    clock += 24 * 3600 * 1000;
    assert.equal((await t.spin(t.player(), "klv")).data.result.kind, "klv");
  } finally { t.restore(); }
});
test("published KLV prize with little KLV in the rewards wallet: it waits, nothing pauses, and it is paid after a refill", async () => {
  const t = await setup(LIVE_KLV, LIVE_SIGNER);
  try {
    t.sim.accounts.get(t.kp.address).assets.KLV = 50 * 1000000;
    const w = t.player(), v = t.player();
    await t.spin(w, "klv"); await t.cron();
    assert.equal(t.sim.received(w, "KLV"), 0);
    await t.spin(v, "savo_10"); clock += 3600 * 1000; for (let i = 0; i < 3; i++) await t.cron();
    t.sim.accounts.get(t.kp.address).assets.KLV = 500 * 1000000;
    clock += 3600 * 1000; for (let i = 0; i < 4; i++) await t.cron();
    assert.equal(t.sim.received(w, "KLV"), 100 * 1000000);
    assert.equal(t.sim.received(v, SAVO), 10 * 1000);
  } finally { t.restore(); }
});
test("KLV published before the signer allows it: the payout is refused and every payout stops (why the signer goes first)", async () => {
  const t = await setup(LIVE_KLV, {});
  try {
    const w = t.player();
    await t.spin(w, "klv"); await t.cron();
    assert.equal(t.payouts()[0].status, "review");
    assert.equal(t.sim.received(w, "KLV"), 0);
  } finally { t.restore(); }
});

// ---------- NFTs ----------
test("NFTs: an item appears only after the chain shows the rewards wallet holds it; won once; delivered", async () => {
  const t = await setup(
    { WHEEL_NFT_COLLECTIONS: "SAVOHERO-AB12", WHEEL_NFT_DAILY_LIMIT: "1" },
    { SIGNER_NFT_COLLECTIONS: "SAVOHERO-AB12", SIGNER_NFT_DAILY_CAP: "1", SIGNER_NFT_PER_WALLET_DAY: "1" }
  );
  try {
    t.db.sqlite.exec(`INSERT INTO wheel_nft_items (asset_id, name, category) VALUES
      ('SAVOHERO-AB12/7', 'Zarion Genesis', 'hero'), ('SAVOHERO-AB12/8', 'Crystal Blade', 'weapon'), ('OTHER-ZZ99/1', 'Not allowed', 'pet')`);
    const viewer = t.player();
    // Not created / not held yet: not on the wheel.
    await t.cron();
    assert.equal((await t.status(viewer)).data.slices.some(x => x.kind === "nft"), false);
    // The owner mints them into the rewards wallet; the next check makes them available.
    t.sim.fund(t.kp.address, "SAVOHERO-AB12/7", 1);
    t.sim.fund(t.kp.address, "SAVOHERO-AB12/8", 1);
    t.sim.fund(t.kp.address, "OTHER-ZZ99/1", 1);
    await t.cron();
    const s = (await t.status(viewer)).data;
    assert.equal(s.slices.some(x => x.kind === "nft"), true);
    assert.deepEqual(s.pools.nft.available.map(i => i.name).sort(), ["Crystal Blade", "Zarion Genesis"]);
    const w = t.player();
    const r = await t.spin(w, "nft", { quiet: true });
    assert.equal(r.data.result.kind, "nft");
    const won = t.db.sqlite.prepare("SELECT * FROM wheel_nft_items WHERE spin_id = ?").get(r.data.result.spinId);
    assert.equal(won.status, "reserved");
    await t.cron(); await t.cron();
    assert.equal(t.sim.balance(w, won.asset_id), 1);
    assert.equal(t.db.sqlite.prepare("SELECT status FROM wheel_nft_items WHERE asset_id = ?").get(won.asset_id).status, "delivered");
    // Daily NFT limit reached: the slice gives crystals now.
    const r2 = await t.spin(t.player(), "nft");
    assert.equal(r2.data.result.kind, "game");
    // An item the wallet no longer holds disappears from the wheel.
    const left = t.db.sqlite.prepare("SELECT asset_id FROM wheel_nft_items WHERE status = 'available'").get();
    t.sim.accounts.get(t.kp.address).assets[left.asset_id] = 0;
    await t.cron();
    assert.equal((await t.status(viewer)).data.slices.some(x => x.kind === "nft"), false);
  } finally { t.restore(); }
});

test("two players can never win the same NFT, even at the same moment", async () => {
  const t = await setup(
    { WHEEL_NFT_COLLECTIONS: "SAVOHERO-AB12", WHEEL_NFT_DAILY_LIMIT: "10" },
    { SIGNER_NFT_COLLECTIONS: "SAVOHERO-AB12", SIGNER_NFT_DAILY_CAP: "10", SIGNER_NFT_PER_WALLET_DAY: "1" }
  );
  try {
    t.db.sqlite.exec("INSERT INTO wheel_nft_items (asset_id, name, category) VALUES ('SAVOHERO-AB12/1', 'Only One', 'pet')");
    t.sim.fund(t.kp.address, "SAVOHERO-AB12/1", 1);
    await t.cron();
    const players = Array.from({ length: 20 }, () => t.player());
    slicesForForce = (await t.status(players[0])).data.slices;
    // Every spin draws its slice, and every spin that still sees the NFT available also draws which
    // item it would get: queue enough forced draws for both (the queue is reset by the next setup).
    for (let i = 0; i < players.length * 3; i++) forced.push("nft");
    const results = await Promise.all(players.map(w => t.call(w, "POST", "/api/player/wheel/spin", {})));
    await Promise.all(results.flatMap(r => r.pending));
    assert.equal(results.filter(r => r.data.result && r.data.result.kind === "nft").length, 1);
    assert.equal(results.filter(r => r.data.result && r.data.result.kind === "game").length, 19);
    for (let i = 0; i < 3; i++) await t.cron();
    assert.equal(t.sim.transfers.filter(x => x.assetId === "SAVOHERO-AB12/1").length, 1);
  } finally { t.restore(); }
});

test("history shows prizes, payout status and transaction links, newest first, only to the owner", async () => {
  const t = await setup();
  try {
    const w = t.player();
    await t.spin(w, "stone_25");
    clock += 25 * 3600 * 1000;
    await t.spin(w, "savo_10");
    await t.cron();
    const me = (await t.status(w)).data.me;
    assert.deepEqual(me.history.map(h => h.prize), ["savo_10", "stone_25"]);
    assert.equal(me.history[0].payout.status, "paid");
    assert.equal(me.history[1].payout, null);
    assert.equal(me.canSpin, false);
    const anon = (await t.status(null)).data;
    assert.equal(anon.me, undefined);
  } finally { t.restore(); }
});

test("mining days: counted once per UTC day by the server, and a progress upload cannot raise them", async () => {
  const t = await setup();
  try {
    const w = randomAddress(); seed(t.db, w, 0, 0);
    const days = () => progressOf(t.db, w).miningStats.days;
    const mine = async (n) => { for (let i = 0; i < n; i++) assert.equal((await t.call(w, "POST", "/api/player/mine", {})).status, 200); };
    await mine(9);
    assert.equal(days(), 0); // 9 actions: the day does not count yet
    await mine(1);
    assert.equal(days(), 1); // 10th action of the day
    await mine(15);
    assert.equal(days(), 1); // counted once per day
    clock += 25 * 3600 * 1000;
    await mine(10);
    assert.equal(days(), 2);
    const p = progressOf(t.db, w);
    p.miningStats.days = 99;
    const v = t.db.sqlite.prepare("SELECT version FROM player_progress WHERE wallet_address = ?").get(w).version;
    assert.equal((await t.call(w, "PUT", "/api/player/progress", { progress: p, baseVersion: v })).status, 200);
    assert.equal(days(), 2);
  } finally { t.restore(); }
});

test("wallets that mined before the day counter existed start at 1 day", async () => {
  const t = await setup();
  try {
    const w = randomAddress();
    const old = P(80); delete old.miningStats.days;
    t.db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(w, JSON.stringify(old));
    const st = await t.status(w);
    assert.equal(st.data.me.mineDays, 1);
    assert.equal(st.data.me.onchainPrizesUnlocked, false);
  } finally { t.restore(); }
});

// ---------- any review pauses everything; resuming needs a person ----------
const pauseRow = (t) => t.db.sqlite.prepare("SELECT value, expires_at FROM wheel_state WHERE key = 'breaker'").get();
const pauseLog = (t) => t.db.sqlite.prepare("SELECT value FROM wheel_state WHERE key LIKE 'pause_log:%' ORDER BY key").all().map(r => r.value);

test("a payout that fails 3 times on chain pauses ALL payouts, logs the reason, and nothing else is sent", async () => {
  const t = await setup();
  try {
    const a = t.player(), b = t.player(), c = t.player();
    for (const w of [a, b, c]) await t.spin(w, "savo_10", { quiet: true });
    t.sim.failAll = true;
    for (let i = 0; i < 6; i++) await t.cron();
    const first = t.payouts().find(p => p.status === "review");
    assert.ok(first, "one payout is in review");
    assert.match(first.last_error, /failed 3 times/);
    assert.equal(t.payouts().filter(p => p.status === "queued").length, 2); // the others were never sent
    assert.equal(t.sim.transfers.length, 0);
    assert.match(pauseRow(t).value, /payout in review/);
    assert.equal(pauseLog(t).length, 1);
    assert.equal((await t.status(a)).data.payouts.paused, true);
    // Even with the chain healthy again and many runners at once: nothing is sent during the pause.
    t.sim.failAll = false;
    const before = t.sim.broadcasts;
    await Promise.all(Array.from({ length: 5 }, () => t.cron()));
    assert.equal(t.sim.broadcasts, before);
    assert.equal(t.sim.transfers.length, 0);
  } finally { t.restore(); }
});

test("an executed payout that is not visible after one hour pauses ALL payouts", async () => {
  const t = await setup();
  try {
    const a = t.player(), b = t.player();
    for (const w of [a, b]) await t.spin(w, "savo_10", { quiet: true });
    t.sim.indexLag = 1e9; // executed on chain, never shown by the API
    // First run: the transaction is sent; the run ends when the clock jumps past its time budget.
    const jump = setTimeout(() => { clock += 61 * 60 * 1000; }, 30);
    await t.cron();
    clearTimeout(jump);
    await t.cron(); // more than an hour later: the signer sends it to review
    const review = t.payouts().filter(p => p.status === "review");
    assert.equal(review.length, 1);
    assert.match(review[0].last_error, /not visible after 1 hour/);
    assert.equal(t.payouts().filter(p => p.status === "queued").length, 1);
    assert.match(pauseRow(t).value, /payout in review/);
    assert.equal(t.sim.transfers.length, 1); // only the one that executed; nothing after it
  } finally { t.restore(); }
});

test("after 24 hours payouts stay paused while a payout is unresolved; they resume only after a manual decision", async () => {
  const t = await setup();
  try {
    const a = t.player(), b = t.player();
    for (const w of [a, b]) await t.spin(w, "savo_10", { quiet: true });
    t.sim.failAll = true;
    for (let i = 0; i < 6; i++) await t.cron();
    t.sim.failAll = false;
    const stuck = t.payouts().find(p => p.status === "review");
    // 25 hours later: the 24-hour pause is over, but the payout is still unresolved.
    clock += 25 * 3600 * 1000;
    await t.cron();
    assert.equal(t.sim.transfers.length, 0);
    assert.equal((await t.status(a)).data.payouts.paused, true);
    // Retrying the same payout id does NOT pay it again behind the owner's back: the signer keeps it in review.
    t.db.sqlite.prepare("UPDATE wheel_payouts SET status = 'queued' WHERE id = ?").run(stuck.id);
    await t.cron();
    assert.equal(t.sim.transfers.length, 0);
    assert.equal(t.payouts().find(p => p.id === stuck.id).status, "review");
    assert.equal(pauseLog(t).length, 2); // a new pause, logged again
    // The owner pays that prize by hand, records it, and only then do payouts resume (after the new 24 h).
    t.db.sqlite.prepare("UPDATE wheel_payouts SET status = 'paid', last_error = 'resolved manually by the owner' WHERE id = ?").run(stuck.id);
    await t.cron();
    assert.equal(t.sim.transfers.length, 0); // the new 24-hour pause still runs
    clock += 25 * 3600 * 1000;
    await t.cron();
    assert.equal((await t.status(a)).data.payouts.paused, false);
    assert.equal(t.payouts().filter(p => p.status === "paid").length, 2);
    assert.equal(t.sim.transfers.length, 1); // the other prize, paid exactly once
  } finally { t.restore(); }
});

test("a mining requirement of 0 works only in test mode; open to everyone, the defaults come back", async () => {
  const tester = randomAddress();
  const zero = { WHEEL_MIN_MINE_ACTIONS: "0", WHEEL_MIN_MINE_DAYS: "0" };
  let t = await setup({ ...zero, WHEEL_ENABLED: undefined, WHEEL_TEST_WALLETS: tester });
  try {
    seed(t.db, tester, 0, 0);
    assert.equal((await t.status(tester)).data.me.onchainPrizesUnlocked, true);
  } finally { t.restore(); }
  t = await setup(zero);
  try {
    const w = randomAddress(); seed(t.db, w, 10, 1);
    assert.equal((await t.status(w)).data.me.onchainPrizesUnlocked, false);
    const ok = randomAddress(); seed(t.db, ok, 50, 3);
    assert.equal((await t.status(ok)).data.me.onchainPrizesUnlocked, true);
  } finally { t.restore(); }
});

// ---------- the real wrangler.toml ----------
// Reads the [vars] of this branch's wrangler.toml (what Workers Builds deploys from main) and checks how
// the wheel behaves with exactly those settings. Only the rewards wallet is swapped for the simulated one.
function wranglerVars() {
  const text = readFileSync(path.join(here, "..", "..", "wrangler.toml"), "utf8");
  const vars = {}; let inVars = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) { inVars = line === "[vars]"; continue; }
    if (!inVars || !line || line.startsWith("#")) continue;
    const m = line.match(/^([A-Z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*$/);
    if (m) vars[m[1]] = m[2] ?? m[3];
  }
  return vars;
}

test("wrangler.toml: the wheel is open to every player, with the anti multi-wallet mining requirement", async () => {
  const vars = wranglerVars();
  assert.equal(vars.WHEEL_ENABLED, "true");
  assert.equal(vars.WHEEL_PAYOUTS_ENABLED, "true");
  assert.equal("WHEEL_MIN_MINE_ACTIONS" in vars, false, "test-only 0 must be removed when the wheel opens");
  assert.equal("WHEEL_MIN_MINE_DAYS" in vars, false, "test-only 0 must be removed when the wheel opens");
  assert.equal("WHEEL_SAVO_DAILY_POOL_UNITS" in vars, false, "daily SAVO pool stays at the 1,000 SAVO default");
  const keep = {};
  for (const k of Object.keys(vars)) if (k.startsWith("WHEEL_") && k !== "WHEEL_REWARDS_WALLET") keep[k] = vars[k];
  const t = await setup({ WHEEL_ENABLED: undefined, WHEEL_PAYOUTS_ENABLED: undefined, ...keep });
  try {
    const anyone = t.player();
    const s = (await t.status(anyone)).data;
    assert.equal(s.open, true);
    assert.notEqual(s.testMode, true);
    assert.equal((await t.spin(anyone)).status, 200);
    // a new wallet cannot win SAVO yet; after 50 mining actions on 3 different days it can
    const fresh = randomAddress(); seed(t.db, fresh, 10, 1);
    assert.equal((await t.status(fresh)).data.me.onchainPrizesUnlocked, false);
    const miner = randomAddress(); seed(t.db, miner, 50, 3);
    assert.equal((await t.status(miner)).data.me.onchainPrizesUnlocked, true);
    // the owner's test wallet now follows the same rule as every player
    const tester = vars.WHEEL_TEST_WALLETS.split(",")[0].trim(); seed(t.db, tester, 0, 0);
    assert.equal((await t.status(tester)).data.me.onchainPrizesUnlocked, false);
  } finally { t.restore(); }
});
