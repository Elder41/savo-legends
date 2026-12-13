// Tests for Campfire Chat: only signed-in players can post, messages are bound to the signed-in
// wallet, and a name used by one wallet cannot be used by another.
// Runs worker.js against an in-memory SQLite stand-in for D1. No real Worker, D1 or wallet.
//   node --test worker/tests/chat.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
const A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s";
const B = "klv13skfjsmnt67g7tt6tp2nyuyzyt62ufh22t3k97yjk6kg5ws5j7nq5mrnnr";

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  const db = {
    sqlite,
    prepare(sql) {
      let params = [];
      const st = {
        bind(...a) { params = a; return st; },
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async run() { const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; }
      };
      return st;
    }
  };
  return db;
}
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}
let ip = 0;
async function post(db, wallet, body) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "10.0.0." + (++ip) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const r = await worker.fetch(new Request("https://w.test/api/messages", { method: "POST", headers, body: JSON.stringify(body) }), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  return { status: r.status, data: await r.json() };
}
async function list(db) {
  const r = await worker.fetch(new Request("https://w.test/api/messages"), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  return (await r.json()).messages;
}

test("posting without sign-in is refused", async () => {
  const db = makeDb();
  const r = await post(db, null, { displayName: "ElderLegend", message: "hi" });
  assert.equal(r.status, 401);
  assert.match(r.data.error, /Sign in/);
});

test("a forged token is refused", async () => {
  const db = makeDb();
  const headers = { "Content-Type": "application/json", Authorization: "Bearer aaa.bbb.ccc" };
  const r = await worker.fetch(new Request("https://w.test/api/messages", { method: "POST", headers, body: JSON.stringify({ displayName: "X", message: "hi" }) }), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  assert.equal(r.status, 401);
});

test("a signed-in message is stored with the session wallet, not one from the body", async () => {
  const db = makeDb();
  const r = await post(db, A, { displayName: "ElderLegend", message: "hello", walletAddress: B });
  assert.equal(r.status, 201);
  const row = db.sqlite.prepare("SELECT wallet_address FROM savo_chat_messages WHERE id = ?").get(r.data.message.id);
  assert.equal(row.wallet_address, A);
  assert.equal(r.data.message.wallet_tag, "klv1x6…du7s");
  assert.equal(r.data.message.verified, true);
  assert.equal(r.data.message.wallet_address, undefined, "full address is not returned");
});

test("another wallet cannot use a name already used by a wallet (case-insensitive)", async () => {
  const db = makeDb();
  assert.equal((await post(db, A, { displayName: "ElderLegend", message: "first" })).status, 201);
  const r = await post(db, B, { displayName: "elderlegend", message: "I am Elder" });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /already used/);
});

test("the same wallet can keep using its name", async () => {
  const db = makeDb();
  assert.equal((await post(db, A, { displayName: "ElderLegend", message: "one" })).status, 201);
  assert.equal((await post(db, A, { displayName: "ElderLegend", message: "two" })).status, 201);
});

test("old messages without a wallet do not reserve a name and show as unverified", async () => {
  const db = makeDb();
  await list(db); // creates the schema
  db.sqlite.prepare("INSERT INTO savo_chat_messages (room_key, display_name, wallet_address, message) VALUES ('campfire-main', 'ElderLegend', NULL, 'old')").run();
  const r = await post(db, A, { displayName: "ElderLegend", message: "now verified" });
  assert.equal(r.status, 201);
  const msgs = await list(db);
  assert.equal(msgs[0].verified, false);
  assert.equal(msgs[0].wallet_tag, null);
  assert.equal(msgs[1].verified, true);
  assert.equal(msgs[1].wallet_tag, "klv1x6…du7s");
  assert.ok(msgs.every(m => !("wallet_address" in m)), "full addresses never listed");
});

// ---- One name per wallet (owner request, 2026-12-13) ----

test("a wallet that sends no name gets a user name, never an empty or generic one", async () => {
  const db = makeDb();
  const r1 = await post(db, A, { message: "no name" });
  assert.equal(r1.status, 201);
  assert.equal(r1.data.message.display_name, "Player-" + A.slice(-6).toUpperCase());
  const r2 = await post(db, B, { displayName: "Player", message: "generic" });
  assert.equal(r2.status, 201);
  assert.equal(r2.data.message.display_name, "Player-" + B.slice(-6).toUpperCase());
});

test("a wallet with a chat name keeps it when it sends no name", async () => {
  const db = makeDb();
  assert.equal((await post(db, A, { displayName: "ElderLegend", message: "one" })).status, 201);
  const r = await post(db, A, { displayName: "", message: "two" });
  assert.equal(r.status, 201);
  assert.equal(r.data.message.display_name, "ElderLegend");
});

test("a new wallet with a saved profile name uses it in the chat", async () => {
  const db = makeDb();
  await list(db);
  db.sqlite.exec("DROP TABLE IF EXISTS players; CREATE TABLE players (id INTEGER PRIMARY KEY, wallet_address TEXT UNIQUE, username TEXT NOT NULL)");
  db.sqlite.prepare("INSERT INTO players (wallet_address, username) VALUES (?, 'SwampHero')").run(A);
  const r = await post(db, A, { message: "hi" });
  assert.equal(r.data.message.display_name, "SwampHero");
});

test("every message from one wallet shows its current name", async () => {
  const db = makeDb();
  await post(db, A, { displayName: "Player", message: "first" });
  await post(db, A, { displayName: "ElderLegend", message: "second" });
  await post(db, B, { displayName: "Frog", message: "other" });
  const msgs = await list(db);
  assert.deepEqual(msgs.map(m => m.display_name), ["ElderLegend", "ElderLegend", "Frog"]);
  assert.ok(msgs.every(m => m.verified && m.wallet_tag));
});

test("names that look like a wallet or another wallet's automatic name are refused", async () => {
  const db = makeDb();
  assert.equal((await post(db, B, { displayName: "klv1x6aavh0ck", message: "x" })).status, 400);
  assert.equal((await post(db, B, { displayName: "Player-" + A.slice(-6).toUpperCase(), message: "x" })).status, 400);
  assert.equal((await post(db, A, { displayName: "Player-" + A.slice(-6).toUpperCase(), message: "mine" })).status, 201);
});
