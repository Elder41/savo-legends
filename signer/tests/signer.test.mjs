// Reward signer tests: transaction encoding against a REAL mainnet transaction, the key check, every
// limit, and "never pay twice" under retries, lost answers, failed transactions and a slow indexer.
//   node --test signer/tests/signer.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import signerWorker, { RewardSigner, blake2b256, encodeRawData, decodeAddress, encodeAddress } from "../index.js";
import { KleverSim, MemoryStorage, newKeypair, randomAddress, API, NODE } from "../../worker/tests/helpers/klever-sim.mjs";

const hex = b => Buffer.from(b).toString("hex");
const SAVO = "SAVO-3EX7";
const TOKEN = "t".repeat(40);
const ADMIN_TOKEN = "a".repeat(48);

// ---------- encoding: must give the exact bytes Klever hashes and signs ----------
test("BLAKE2b-256 matches the RFC 7693 / Python hashlib values", () => {
  const vectors = {
    "": "0e5751c026e543b2e8ab2eb06099daa1d1e5df47778f7787faab45cdf12fe3a8",
    "abc": "bddd813c634239723171ef3fee98579b94964e3bb1cb3e427262c8c068d52319",
    ["z".repeat(129)]: "db288c576f314569b2e2533bff1c045c4b168ce326c3d7b30329b01b965b02c1",
    ["q".repeat(1000)]: "1b74af1c62dbe640f608910d3928ba8f2f3117e066cde20db1ce4d7769e14e05"
  };
  for (const [input, want] of Object.entries(vectors)) assert.equal(hex(blake2b256(new TextEncoder().encode(input))), want);
});

test("our encoding reproduces a real mainnet transaction: its hash and its Ed25519 signature", async () => {
  // The owner's shop test payment (1 KLV, memo SAVO:5ee1772007b6224cb0efdc1e), block 34919980.
  const sender = decodeAddress("klv1egf0ls9utkgxxn2avnuvq5nzau5jzdd483340eaq3zkjgxvdjrvqxvc4zg");
  const raw = {
    nonce: 3004, sender,
    contracts: [{ to: decodeAddress("klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"), assetId: "KLV", amount: 1000000 }],
    data: [new TextEncoder().encode("SAVO:5ee1772007b6224cb0efdc1e")],
    kAppFee: 1000000, bandwidthFee: 2232000, version: 1, chainId: "108"
  };
  const hash = blake2b256(encodeRawData(raw));
  assert.equal(hex(hash), "371adba21314651172dad5cf9b748ed005570377ee17d6affe03d5d3e6529d4e");
  const signature = Buffer.from("2c77b689120327eef060e384654d2343cd11d2c577824d1d9d68fafe306e23ab8428802c23f27b6ba91e95923ddf6d6268677fed823c12c41e9f12039734b303", "hex");
  const key = await crypto.subtle.importKey("raw", sender, { name: "Ed25519" }, false, ["verify"]);
  assert.equal(await crypto.subtle.verify("Ed25519", key, signature, hash), true);
});

test("addresses: checksum, length and round trip", () => {
  const a = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr";
  assert.equal(encodeAddress(decodeAddress(a)), a);
  assert.equal(decodeAddress(a.slice(0, -1) + "q"), null);                 // bad checksum
  assert.equal(decodeAddress("klvlltm53p8dx0v0wa9akl6.aram4yvcnsc7nz4ks5etfxr"), null);
  assert.equal(decodeAddress(a.toUpperCase()), null);
  assert.equal(decodeAddress("klv1buyerbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"), null);
});

// ---------- a signer wired to the simulated chain ----------
const realNow = Date.now;
// Daily caps follow UTC days: the tests run on a clock that starts at 12:00 UTC, so running them
// close to midnight cannot split one test across two days.
const NOON = (() => { const d = new Date(realNow()); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 12) - realNow(); })();
let clock = NOON;
Date.now = () => realNow() + clock;

async function setup(extraEnv = {}) {
  const sim = new KleverSim();
  const restore = sim.install();
  const kp = await newKeypair();
  sim.fund(kp.address, SAVO, 5000 * 1000);
  sim.fund(kp.address, "KLV", 1000 * 1000000);
  const env = { REWARD_WALLET_ADDRESS: kp.address, REWARD_WALLET_PRIVATE_KEY: kp.privateKeyHex, KLEVER_API: API, KLEVER_NODE: NODE, SIGNER_SHARED_SECRET: TOKEN, SIGNER_ADMIN_SECRET: ADMIN_TOKEN, ...extraEnv };
  const signer = new RewardSigner({ storage: new MemoryStorage() }, env);
  env.REWARD_SIGNER = { idFromName: () => "x", get: () => signer };
  const call = async (path, body, token = TOKEN, adminToken = "") => {
    const headers = { "Content-Type": "application/json", "X-Signer-Token": token };
    if (adminToken) headers["X-Signer-Admin-Token"] = adminToken;
    const r = await signerWorker.fetch(new Request("https://reward-signer" + path, {
      method: body === undefined ? "GET" : "POST", headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    }), env);
    return { http: r.status, ...(await r.json()) };
  };
  const pay = (id, to, units, assetId = SAVO) => call("/payout", { payoutId: id, to, assetId, units });
  // Calls until the payout is settled (like the cron does).
  const settle = async (id, to, units, assetId = SAVO) => {
    let r;
    for (let i = 0; i < 20; i++) { r = await pay(id, to, units, assetId); if (r.status !== "pending" && r.status !== "busy") return r; clock += 25000; }
    return r;
  };
  return { sim, restore, kp, env, signer, call, pay, settle };
}
let idN = 0;
const pid = () => (++idN).toString(16).padStart(24, "0");

test("the signer cannot be reached without the shared token, and refuses a key that is not the rewards wallet's", async () => {
  const t = await setup();
  try {
    assert.equal((await t.call("/payout", { payoutId: pid(), to: randomAddress(), assetId: SAVO, units: 1000 }, "wrong")).http, 403);
    assert.equal((await t.call("/payout", { payoutId: pid(), to: randomAddress(), assetId: SAVO, units: 1000 }, "")).http, 403);
    const other = await newKeypair();
    t.env.REWARD_WALLET_PRIVATE_KEY = other.privateKeyHex; // a key of ANOTHER wallet
    const r = await t.pay(pid(), randomAddress(), 1000);
    assert.equal(r.status, "refused");
    assert.equal(t.sim.broadcasts, 0);
    assert.equal(JSON.stringify(r).includes(other.privateKeyHex), false);
  } finally { t.restore(); }
});

test("a valid SAVO payout is signed, sent once and confirmed; asking again returns the same hash", async () => {
  const t = await setup();
  try {
    const to = randomAddress(), id = pid();
    const first = await t.pay(id, to, 10000);
    assert.equal(first.status, "pending");
    assert.match(first.txHash, /^[0-9a-f]{64}$/);
    const done = await t.settle(id, to, 10000);
    assert.equal(done.status, "confirmed");
    assert.equal(done.txHash, first.txHash);
    for (let i = 0; i < 5; i++) assert.equal((await t.pay(id, to, 10000)).txHash, first.txHash);
    assert.equal(t.sim.received(to, SAVO), 10000);
    assert.equal(t.sim.transfers.length, 1);
  } finally { t.restore(); }
});

test("the same payout id can never be reused for another recipient, asset or amount", async () => {
  const t = await setup();
  try {
    const to = randomAddress(), id = pid();
    await t.settle(id, to, 10000);
    assert.equal((await t.pay(id, randomAddress(), 10000)).status, "refused");
    assert.equal((await t.pay(id, to, 20000)).status, "refused");
    assert.equal(t.sim.transfers.length, 1);
  } finally { t.restore(); }
});

test("validation: bad addresses, the rewards wallet itself, other assets and amounts over the limit are refused", async () => {
  const t = await setup();
  try {
    for (const [to, assetId, units] of [
      ["klv1buyerbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", SAVO, 1000],
      [t.kp.address, SAVO, 1000],
      [randomAddress(), "USDT-A1B2", 1000],
      [randomAddress(), SAVO, 100001],     // above 100 SAVO per payout
      [randomAddress(), SAVO, 0],
      [randomAddress(), SAVO, 1.5],
      [randomAddress(), "KLV", 1000000],   // KLV is off until configured
      [randomAddress(), "HERO-AB12/7", 1]  // NFT collection not allow-listed
    ]) assert.equal((await t.pay(pid(), to, units, assetId)).status, "refused", `${assetId} ${units}`);
    assert.equal(t.sim.broadcasts, 0);
  } finally { t.restore(); }
});

test("the signer's own daily cap (1,000 SAVO) and per-recipient cap hold even if the game asks for more", async () => {
  const t = await setup();
  try {
    let paid = 0, limited = 0;
    for (let i = 0; i < 15; i++) {
      const r = await t.settle(pid(), randomAddress(), 100000);
      if (r.status === "confirmed") paid++; else if (r.status === "limit") limited++;
    }
    assert.equal(paid, 10);
    assert.equal(limited, 5);
    assert.equal(t.sim.transfers.reduce((s, x) => s + x.amount, 0), 1000 * 1000);
    // Per recipient: 100 SAVO a day by default.
    const t2 = await setup();
    try {
      const to = randomAddress();
      assert.equal((await t2.settle(pid(), to, 60000)).status, "confirmed");
      assert.equal((await t2.pay(pid(), to, 50000)).status, "limit");
    } finally { t2.restore(); }
  } finally { t.restore(); }
});

test("a lost broadcast answer and network errors only ever re-send the SAME transaction", async () => {
  const t = await setup();
  try {
    const to = randomAddress(), id = pid();
    t.sim.loseNextResponse = true;                    // executed on chain, answer lost
    const a = await t.pay(id, to, 25000);
    assert.equal(a.status, "pending");
    const b = await t.settle(id, to, 25000);
    assert.equal(b.status, "confirmed");
    assert.equal(b.txHash, a.txHash);
    const id2 = pid();
    t.sim.dropNextBroadcast = true;                   // never reached the node
    const c = await t.pay(id2, to, 10000);
    const d = await t.settle(id2, to, 10000);
    assert.equal(d.status, "confirmed");
    assert.equal(d.txHash, c.txHash);
    assert.equal(t.sim.received(to, SAVO), 35000);
    assert.equal(t.sim.transfers.length, 2);
  } finally { t.restore(); }
});

test("a transaction that FAILED on chain is replaced by a new one, and the prize is paid exactly once", async () => {
  const t = await setup();
  try {
    const to = randomAddress(), id = pid();
    t.sim.failNext = true;
    const a = await t.pay(id, to, 10000);
    const b = await t.settle(id, to, 10000);
    assert.equal(b.status, "confirmed");
    assert.notEqual(b.txHash, a.txHash);
    assert.equal(b.attempts, 2);
    assert.equal(t.sim.received(to, SAVO), 10000);
    assert.equal(t.sim.txs.get(a.txHash).status, "fail");
  } finally { t.restore(); }
});

test("a slow indexer (nonce moved, transaction not visible yet) never leads to a second transaction", async () => {
  const t = await setup();
  try {
    const to = randomAddress(), id = pid();
    t.sim.indexLag = 6;
    const a = await t.pay(id, to, 10000);
    for (let i = 0; i < 4; i++) { const r = await t.pay(id, to, 10000); assert.equal(r.status, "pending"); assert.equal(r.txHash, a.txHash); }
    t.sim.indexLag = 0;
    assert.equal((await t.settle(id, to, 10000)).status, "confirmed");
    assert.equal(t.sim.transfers.length, 1);
    assert.equal(t.sim.broadcasts, 1);
  } finally { t.restore(); }
});

test("one transaction in flight at a time: a second payout waits until the first is settled", async () => {
  const t = await setup();
  try {
    t.sim.indexLag = 2;
    const A = randomAddress(), B = randomAddress(), idA = pid(), idB = pid();
    const a = await t.pay(idA, A, 10000);
    assert.equal(a.status, "pending");
    const b = await t.pay(idB, B, 10000);             // first is executed but not visible yet
    assert.equal(b.status, "busy");
    assert.equal((await t.settle(idB, B, 10000)).status, "confirmed");
    assert.equal((await t.settle(idA, A, 10000)).status, "confirmed");
    assert.equal(t.sim.transfers.length, 2);
  } finally { t.restore(); }
});

test("50 simultaneous requests for the same payout produce exactly one transfer", async () => {
  const t = await setup();
  try {
    const to = randomAddress(), id = pid();
    const results = await Promise.all(Array.from({ length: 50 }, () => t.pay(id, to, 10000)));
    const hashes = new Set(results.map(r => r.txHash).filter(Boolean));
    assert.equal(hashes.size, 1);
    await t.settle(id, to, 10000);
    assert.equal(t.sim.transfers.length, 1);
    // And 30 different payouts at once: 30 transfers, all different nonces, no duplicates.
    const many = Array.from({ length: 30 }, () => ({ id: pid(), to: randomAddress() }));
    for (let round = 0; round < 40 && t.sim.transfers.length < 31; round++) {
      await Promise.all(many.map(m => t.pay(m.id, m.to, 1000)));
      clock += 25000;
    }
    assert.equal(t.sim.transfers.length, 31);
    for (const m of many) assert.equal(t.sim.received(m.to, SAVO), 1000);
  } finally { t.restore(); }
});

test("not enough SAVO or KLV for the fee: nothing is signed, the payout waits", async () => {
  const t = await setup();
  try {
    const poor = await setup();
    try {
      poor.sim.accounts.get(poor.kp.address).assets[SAVO] = 5000;
      assert.equal((await poor.pay(pid(), randomAddress(), 10000)).status, "insufficient_funds");
      poor.sim.accounts.get(poor.kp.address).assets.KLV = 1000;
      assert.equal((await poor.pay(pid(), randomAddress(), 1000)).status, "insufficient_funds");
      assert.equal(poor.sim.broadcasts, 0);
    } finally { poor.restore(); }
  } finally { t.restore(); }
});

test("emergency stops: SIGNER_PAUSED, and an automatic halt when the node describes a different transaction", async () => {
  const t = await setup({ SIGNER_PAUSED: "true" });
  try {
    assert.equal((await t.pay(pid(), randomAddress(), 1000)).status, "paused");
    t.env.SIGNER_PAUSED = "";
    t.sim.nodeHash = true;                              // node hash equal to ours: fine
    assert.equal((await t.settle(pid(), randomAddress(), 1000)).status, "confirmed");
    t.sim.nodeHashOverride = "ab".repeat(32);           // node hash different: halt, sign nothing
    const before = t.sim.broadcasts;
    assert.equal((await t.pay(pid(), randomAddress(), 1000)).status, "paused");
    assert.equal((await t.pay(pid(), randomAddress(), 1000)).status, "paused");
    assert.equal(t.sim.broadcasts, before);
    assert.equal((await t.call("/status", undefined, TOKEN, ADMIN_TOKEN)).paused, true);
  } finally { t.restore(); }
});


test("shared payout token cannot inspect signer state or resume an emergency halt", async () => {
  const t = await setup();
  try {
    await t.signer.halt("test emergency");
    assert.equal((await t.call("/status")).http, 403);
    assert.equal((await t.call("/resume", {})).http, 403);
    assert.equal((await t.call("/status", undefined, TOKEN, ADMIN_TOKEN)).paused, true);
    assert.equal((await t.call("/resume", {}, TOKEN, ADMIN_TOKEN)).status, "ok");
    assert.equal((await t.call("/status", undefined, TOKEN, ADMIN_TOKEN)).paused, false);
  } finally { t.restore(); }
});

test("admin endpoints reject an incorrect admin token and fail closed when the admin secret is missing", async () => {
  const t = await setup();
  try {
    await t.signer.halt("test emergency");

    // The shared payout token is not an admin credential.
    assert.equal((await t.call("/status", undefined, TOKEN, TOKEN)).http, 403);
    assert.equal((await t.call("/resume", {}, TOKEN, TOKEN)).http, 403);

    // A missing admin secret must never make an empty or supplied token valid.
    delete t.env.SIGNER_ADMIN_SECRET;
    assert.equal((await t.call("/status", undefined, TOKEN, ADMIN_TOKEN)).http, 403);
    assert.equal((await t.call("/resume", {}, TOKEN, ADMIN_TOKEN)).http, 403);
    assert.equal((await t.call("/status", undefined, TOKEN, "")).http, 403);
    assert.equal((await t.call("/resume", {}, TOKEN, "")).http, 403);
  } finally { t.restore(); }
});

test("a transaction the network keeps refusing goes to review after an hour and pauses the signer", async () => {
  const t = await setup();
  try {
    t.sim.rejectBroadcast = "insufficient bandwidth";
    const to = randomAddress(), id = pid();
    assert.equal((await t.pay(id, to, 1000)).status, "pending");
    clock += 61 * 60 * 1000;
    const r = await t.pay(id, to, 1000);
    assert.equal(r.status, "pending");                 // review recorded, signer halted
    assert.equal((await t.pay(id, to, 1000)).status, "paused");
    assert.equal(t.sim.transfers.length, 0);
  } finally { t.restore(); }
});

test("KLV and NFT payouts work only when configured, with their own caps", async () => {
  const t = await setup({
    SIGNER_KLV_MAX_PER_PAYOUT_UNITS: String(20 * 1000000), SIGNER_KLV_DAILY_CAP_UNITS: String(40 * 1000000), SIGNER_KLV_PER_WALLET_DAY_UNITS: String(20 * 1000000),
    SIGNER_NFT_COLLECTIONS: "SAVOHERO-AB12", SIGNER_NFT_DAILY_CAP: "1", SIGNER_NFT_PER_WALLET_DAY: "1"
  });
  try {
    t.sim.fund(t.kp.address, "SAVOHERO-AB12/7", 1);
    t.sim.fund(t.kp.address, "SAVOHERO-AB12/8", 1);
    assert.equal((await t.settle(pid(), randomAddress(), 20 * 1000000, "KLV")).status, "confirmed");
    assert.equal((await t.settle(pid(), randomAddress(), 20 * 1000000, "KLV")).status, "confirmed");
    assert.equal((await t.pay(pid(), randomAddress(), 20 * 1000000, "KLV")).status, "limit");      // KLV day cap
    assert.equal((await t.pay(pid(), randomAddress(), 2, "SAVOHERO-AB12/7")).status, "refused");    // NFTs: amount 1 only
    const winner = randomAddress();
    assert.equal((await t.settle(pid(), winner, 1, "SAVOHERO-AB12/7")).status, "confirmed");
    assert.equal(t.sim.balance(winner, "SAVOHERO-AB12/7"), 1);
    assert.equal((await t.pay(pid(), randomAddress(), 1, "SAVOHERO-AB12/8")).status, "limit");     // NFT day cap
    assert.equal((await t.pay(pid(), randomAddress(), 1, "SAVOHERO-AB12/9")).status, "limit");
    // SAVO is counted separately.
    assert.equal((await t.settle(pid(), randomAddress(), 100000)).status, "confirmed");
  } finally { t.restore(); }
});
