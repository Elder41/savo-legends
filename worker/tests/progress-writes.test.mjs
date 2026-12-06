// Tests for /api/player/progress writes and progression protection.
//
// Runs worker.js against an in-memory SQLite database that mimics Cloudflare D1
// (prepare/bind/first/run/all, meta.changes). Nothing here touches the real D1,
// the deployed Worker or any wallet.
//
//   node --test worker/tests/
//   WORKER_PATH=/path/to/other/worker.js node --test worker/tests/   (test another version)

import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));

// Print exactly which worker.js is under test, so a run against the wrong version is obvious.
function describeWorker(file) {
  const sha256 = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
  let commit = "not in a git repository";
  try {
    const dir = path.dirname(file);
    const head = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["-C", dir, "status", "--porcelain", "--", path.basename(file)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    commit = head + (dirty ? " (worker.js has uncommitted changes)" : "");
  } catch {}
  return `worker under test: ${file}\ncommit: ${commit}\nsha256: ${sha256}`;
}
console.log(describeWorker(WORKER_PATH));

const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;

const SECRET = "test-secret-not-used-in-production";
const WALLET = "klv1testwalletaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

// ---- D1 stand-in on SQLite, with the production schema recorded on 2026-12-06 ----
// barrier: { match, count } holds the result of each matching read until `count` of them have
// executed. Nothing is changed or skipped: every query runs against the database exactly as the
// Worker sent it. It only fixes the order to "all requests have read, then they write", which is
// the race that can happen on Cloudflare, so the test no longer depends on scheduler timing.
function makeDb({ faults = [], barrier = null } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE player_progress (
      wallet_address TEXT PRIMARY KEY,
      progress_json TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE players (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wallet_address TEXT UNIQUE,
      username TEXT NOT NULL,
      level INTEGER DEFAULT 1,
      experience INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // Yield between every database call so concurrent requests really interleave,
  // as they can on Cloudflare.
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let arrived = 0, release;
  const allArrived = new Promise(resolve => { release = resolve; });
  async function atBarrier(sql) {
    if (!barrier || !barrier.match.test(sql) || arrived >= barrier.count) return;
    arrived++;
    if (arrived === barrier.count) { db.barrierReached = true; release(); }
    // Safety valve: never hang the test run if the second request never reads.
    await Promise.race([allArrived, new Promise(resolve => setTimeout(resolve, 2000))]);
  }
  const db = {
    writes: [],
    barrierReached: false,
    prepare(sql) {
      let params = [];
      const stmt = {
        bind(...args) { params = args; return stmt; },
        async first() {
          await tick();
          const result = sqlite.prepare(sql).get(...params) ?? null;
          await atBarrier(sql);
          return result;
        },
        async all() { await tick(); return { results: sqlite.prepare(sql).all(...params) }; },
        async run() {
          await tick();
          const fault = faults.find(f => !f.used && f.match.test(sql));
          if (fault) { fault.used = true; db.writes.push({ sql, changes: 0, injected: true }); return { meta: { changes: 0 } }; }
          const info = sqlite.prepare(sql).run(...params);
          if (/^\s*(INSERT|UPDATE)/i.test(sql)) db.writes.push({ sql, changes: Number(info.changes) });
          return { meta: { changes: Number(info.changes) } };
        }
      };
      return stmt;
    },
    row(wallet = WALLET) {
      return sqlite.prepare("SELECT progress_json, version FROM player_progress WHERE wallet_address = ?").get(wallet) ?? null;
    },
    seed(progress, version = 1, wallet = WALLET) {
      sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, ?)")
        .run(wallet, JSON.stringify(progress), version);
    }
  };
  return db;
}

// ---- helpers ----
const b64url = bytes => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function token(wallet = WALLET) {
  const enc = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: now, exp: now + 3600 })));
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(header + "." + payload)));
  return header + "." + payload + "." + b64url(sig);
}
async function call(db, method, pathname, body) {
  const res = await worker.fetch(new Request("https://worker.test" + pathname, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + await token() },
    body: body === undefined ? undefined : JSON.stringify(body)
  }), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  return { status: res.status, data: await res.json() };
}
const put = (db, baseVersion, progress) => call(db, "PUT", "/api/player/progress", { baseVersion, progress });

function progress(overrides = {}) {
  return {
    level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1 },
    miningStats: { actions: 0, total: 0 },
    battleStartedAt: 0, marketOffers: [],
    ...overrides
  };
}
const advanced = () => progress({
  level: 10, xp: 50, wins: 20,
  heroLevels: { Zarion: 5, Aquaria: 4, Terrak: 3, Zephir: 2, Solarius: 2, Noctaris: 6 },
  miners: { stone: 5000, copper: 3000, iron: 2000, crystal: 500, pickaxe: 3 }
});
const stored = db => JSON.parse(db.row().progress_json);

// ---- 1. Write verification ----

test("first upload is saved and returns version 1", async () => {
  const db = makeDb();
  const r = await put(db, 0, progress({ level: 2, wins: 3 }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true, version: 1 });
  assert.equal(stored(db).level, 2);
});

// Reads made by the PUT handler before it writes.
const PUT_READ = /^SELECT progress_json, version, updated_at FROM player_progress/;

test("two concurrent first uploads: exactly one succeeds, the other gets 409 with the saved progress", async () => {
  const db = makeDb({ barrier: { match: PUT_READ, count: 2 } });
  const [a, b] = await Promise.all([
    put(db, 0, progress({ wins: 7 })),
    put(db, 0, progress({ wins: 9 }))
  ]);
  assert.ok(db.barrierReached, "both requests read before either wrote (race reproduced)");
  assert.equal(db.writes.length, 2, "both requests attempted their INSERT");
  const ok = [a, b].filter(r => r.status === 200 && r.data.ok);
  const conflict = [a, b].filter(r => r.status === 409 && !r.data.ok);
  assert.equal(ok.length, 1, "exactly one first upload may report success");
  assert.equal(conflict.length, 1, "the other one must report a conflict");
  assert.equal(db.row().version, 1);
  assert.equal(conflict[0].data.version, 1);
  assert.equal(conflict[0].data.progress.wins, stored(db).wins, "conflict returns what the server really kept");
  const winner = ok[0] === a ? 7 : 9;
  assert.equal(stored(db).wins, winner, "the stored row belongs to the request that reported success");
});

test("two concurrent updates on the same version: exactly one succeeds", async () => {
  const db = makeDb({ barrier: { match: PUT_READ, count: 2 } });
  db.seed(progress({ potions: 10 }), 4);
  const [a, b] = await Promise.all([
    put(db, 4, progress({ potions: 8 })),
    put(db, 4, progress({ potions: 6 }))
  ]);
  assert.ok(db.barrierReached, "both requests read version 4 before either wrote (race reproduced)");
  assert.equal(db.writes.length, 2, "both requests attempted their UPDATE");
  assert.equal([a, b].filter(r => r.status === 200).length, 1);
  assert.equal([a, b].filter(r => r.status === 409).length, 1);
  assert.equal(db.row().version, 5);
  const winner = [a, b].find(r => r.status === 200) === a ? 8 : 6;
  assert.equal(stored(db).potions, winner, "the stored row belongs to the request that reported success");
});

test("INSERT that writes zero rows never returns ok", async () => {
  const db = makeDb({ faults: [{ match: /^\s*INSERT INTO player_progress/i }] });
  const r = await put(db, 0, progress({ wins: 2 }));
  assert.equal(r.status, 409);
  assert.equal(r.data.ok, false);
  assert.equal(db.row(), null, "nothing was written");
});

test("UPDATE that writes zero rows never returns ok", async () => {
  const db = makeDb({ faults: [{ match: /^\s*UPDATE player_progress/i }] });
  db.seed(progress({ potions: 10 }), 3);
  const r = await put(db, 3, progress({ potions: 4 }));
  assert.equal(r.status, 409);
  assert.equal(r.data.ok, false);
  assert.equal(r.data.version, 3);
  assert.equal(db.row().version, 3, "row unchanged");
  assert.equal(stored(db).potions, 10);
});

test("stale baseVersion still returns 409 without writing", async () => {
  const db = makeDb();
  db.seed(progress({ potions: 10 }), 5);
  const r = await put(db, 4, progress({ potions: 1 }));
  assert.equal(r.status, 409);
  assert.equal(db.row().version, 5);
  assert.equal(stored(db).potions, 10);
});

test("successful update returns the new version", async () => {
  const db = makeDb();
  db.seed(progress({ potions: 10 }), 2);
  const r = await put(db, 2, progress({ potions: 9 }));
  assert.deepEqual(r.data, { ok: true, version: 3 });
  assert.equal(stored(db).potions, 9, "legitimate spending is still allowed");
});

// ---- 2. Progression cannot be reduced (or raised) by an upload ----

test("upload cannot lower level, XP, wins or hero levels", async () => {
  const db = makeDb();
  db.seed(advanced(), 1);
  const r = await put(db, 1, progress());
  assert.equal(r.status, 200);
  const s = stored(db);
  assert.equal(s.level, 10);
  assert.equal(s.xp, 50);
  assert.equal(s.wins, 20);
  assert.deepEqual(s.heroLevels, advanced().heroLevels);
});

test("upload cannot lower XP within the same level", async () => {
  const db = makeDb();
  db.seed(advanced(), 1);
  await put(db, 1, { ...advanced(), xp: 10 });
  assert.equal(stored(db).xp, 50);
});

test("upload still cannot raise level, XP, wins or hero levels", async () => {
  const db = makeDb();
  db.seed(advanced(), 1);
  await put(db, 1, { ...advanced(), level: 50, xp: 99, wins: 999,
    heroLevels: { Zarion: 10, Aquaria: 10, Terrak: 10, Zephir: 10, Solarius: 10, Noctaris: 10 } });
  const s = stored(db);
  assert.equal(s.level, 10);
  assert.equal(s.xp, 50);
  assert.equal(s.wins, 20);
  assert.deepEqual(s.heroLevels, advanced().heroLevels);
});

test("first upload keeps its existing starter caps", async () => {
  const db = makeDb();
  await put(db, 0, progress({ level: 40, wins: 500, heroLevels: { Zarion: 9, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 } }));
  const s = stored(db);
  assert.equal(s.level, 5);
  assert.equal(s.wins, 50);
  assert.equal(s.heroLevels.Zarion, 3);
});

test("server actions still raise progression: battle win", async () => {
  const db = makeDb();
  db.seed({ ...advanced(), xp: 90, battleStartedAt: Date.now() - 6000 }, 1);
  const r = await call(db, "POST", "/api/player/battle/win");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const s = stored(db);
  assert.equal(s.wins, 21);
  assert.equal(s.level, 11);
  assert.equal(s.xp, 20);
});

test("server actions still raise progression: hero upgrade", async () => {
  const db = makeDb();
  db.seed(advanced(), 1);
  const r = await call(db, "POST", "/api/player/hero/upgrade", { hero: "Terrak" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(stored(db).heroLevels.Terrak, 4);
});

test("upload after a server action keeps the server's new progression", async () => {
  const db = makeDb();
  db.seed({ ...advanced(), battleStartedAt: Date.now() - 6000 }, 1);
  await call(db, "POST", "/api/player/battle/win");
  // A stale client that still has the old wins/level uploads its state.
  const r = await put(db, 2, advanced());
  assert.equal(r.status, 200);
  assert.equal(stored(db).wins, 21);
});
