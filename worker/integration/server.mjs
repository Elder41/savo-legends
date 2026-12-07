// SAVO LEGENDS Phase 2 integration environment.
// Runs the REAL worker.js (copied from the PR branch) on Node with its own SQLite file as D1,
// plus a stand-in Klever chain (transactions + wallet signatures). Nothing here talks to
// Cloudflare, production D1 or the real Klever network.
//   node server.mjs   -> worker on :8787, Klever stand-in on :8788
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DB_FILE = process.env.DB_FILE || path.join(here, "test-d1.sqlite");
const WORKER_FILE = process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js");
const worker = (await import(pathToFileURL(WORKER_FILE).href)).default;

// ---------- D1 stand-in on a file (a batch is one transaction) ----------
const sqlite = new DatabaseSync(DB_FILE);
sqlite.exec(`CREATE TABLE IF NOT EXISTS player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
// Tables that exist in production D1 but are not created by worker.js (profile and tournaments,
// not part of Phase 2). Minimal shapes so those routes answer during sign-in.
sqlite.exec(`CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_address TEXT UNIQUE, username TEXT,
  display_name TEXT, selected_hero TEXT NOT NULL DEFAULT 'Zarion', level INTEGER NOT NULL DEFAULT 1, xp INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0, experience INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE IF NOT EXISTS tournaments (id INTEGER PRIMARY KEY, name TEXT, description TEXT, prize_klv INTEGER, status TEXT, start_at TEXT, end_at TEXT, entry_fee INTEGER, prize_pool INTEGER, created_at TEXT);
  CREATE TABLE IF NOT EXISTS tournament_participants (tournament_id INTEGER, player_id TEXT, score INTEGER, placement INTEGER, status TEXT, joined_at TEXT);`);
const tick = () => new Promise(r => setImmediate(r));
const runOne = (sql, params) => { const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; };
const stmt = (sql) => {
  let params = [];
  const st = {
    sql, get params() { return params; },
    bind(...a) { params = a; return st; },
    async first() { await tick(); return sqlite.prepare(sql).get(...params) ?? null; },
    async all() { await tick(); return { results: sqlite.prepare(sql).all(...params) }; },
    async run() { await tick(); return runOne(sql, params); }
  };
  return st;
};
const DB = {
  prepare: stmt,
  async batch(statements) {
    await tick();
    sqlite.exec("BEGIN");
    try { const out = statements.map(s => runOne(s.sql, s.params)); sqlite.exec("COMMIT"); return out; }
    catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  }
};

// ---------- test wallets with real Ed25519 keys ----------
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(v) { const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let c = 1; for (const x of v) { const t = c >>> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((t >>> i) & 1) c ^= G[i]; } return c >>> 0; }
function hrpExpand(h) { return [...[...h].map(c => c.charCodeAt(0) >> 5), 0, ...[...h].map(c => c.charCodeAt(0) & 31)]; }
function toWords(bytes) { let acc = 0, bits = 0; const out = []; for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out.push((acc >> bits) & 31); } } if (bits) out.push((acc << (5 - bits)) & 31); return out; }
function klvAddress(pub) {
  const data = toWords(pub);
  const pm = polymod([...hrpExpand("klv"), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const chk = [0, 1, 2, 3, 4, 5].map(i => (pm >> (5 * (5 - i))) & 31);
  return "klv1" + [...data, ...chk].map(w => CHARSET[w]).join("");
}
const KEYS_FILE = path.join(here, "test-wallets.json");
let saved = fs.existsSync(KEYS_FILE) ? JSON.parse(fs.readFileSync(KEYS_FILE, "utf8")) : null;
if (!saved) {
  saved = {};
  for (const name of ["A", "B", "SHOP", "FEE"]) {
    const { privateKey } = crypto.generateKeyPairSync("ed25519");
    saved[name] = privateKey.export({ format: "jwk" });
  }
  fs.writeFileSync(KEYS_FILE, JSON.stringify(saved));
}
const wallets = {};
for (const [name, jwk] of Object.entries(saved)) {
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  wallets[name] = { key, address: klvAddress(Buffer.from(jwk.x, "base64url")) };
}
// Klever signs keccak256("\x17Klever Signed Message:\n" + len + msg); take that digest from worker.js itself.
const src = fs.readFileSync(WORKER_FILE, "utf8");
const kleverMessageDigest = new Function(src.slice(src.indexOf("const KECCAK_RC"), src.indexOf("const SESSION_TTL_SECONDS")) + "; return kleverMessageDigest;")();
const sign = (name, message) => crypto.sign(null, Buffer.from(kleverMessageDigest(new TextEncoder().encode(message))), wallets[name].key).toString("hex");

// ---------- Klever chain stand-in ----------
const chain = new Map();
let holdIndexing = false; // when true, new transactions answer "not found" (still being indexed)
const held = new Set();

export const ENV = {
  DB,
  PLAYER_SESSION_SECRET: "integration-test-secret",
  KLEVER_API: "http://127.0.0.1:8788",
  KLV_FEE_WALLET: wallets.FEE.address,
  SHOP_ENABLED: "true",
  SHOP_RECEIVER_WALLET: wallets.SHOP.address,
  SHOP_PRICES: JSON.stringify({ pickaxes_10: "1", pickaxes_100: "2", pickaxes_1000: "3" }),
  MINING_BONUS_DAILY_CAP: process.env.MINING_BONUS_DAILY_CAP || "30"
};

async function body(req) { let s = ""; for await (const c of req) s += c; return s; }
function send(res, status, obj, extra = {}) { res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", ...extra }); res.end(JSON.stringify(obj)); }

http.createServer(async (req, res) => {
  const text = req.method === "GET" || req.method === "HEAD" ? undefined : await body(req);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
  const r = await worker.fetch(new Request("http://127.0.0.1:8787" + req.url, { method: req.method, headers, body: text }), ENV);
  const out = Buffer.from(await r.arrayBuffer());
  const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
  res.writeHead(r.status, h); res.end(out);
}).listen(8787, "127.0.0.1");

http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204, {});
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/wallets") return send(res, 200, Object.fromEntries(Object.entries(wallets).map(([n, w]) => [n, w.address])));
  if (url.pathname === "/sign") { const b = JSON.parse(await body(req)); return send(res, 200, { signature: sign(b.name, b.message) }); }
  if (url.pathname === "/hold") { holdIndexing = url.searchParams.get("on") === "1"; if (!holdIndexing) held.clear(); return send(res, 200, { holdIndexing }); }
  if (url.pathname === "/broadcast") {
    const b = JSON.parse(await body(req));
    const hash = crypto.createHash("sha256").update(JSON.stringify(b) + Math.random()).digest("hex");
    chain.set(hash, {
      hash, sender: b.sender, status: "success", resultCode: "Ok", timestamp: Math.floor(Date.now() / 1000), blockNum: 1,
      contract: b.contracts.map(c => ({ type: 0, typeString: "TransferContractType", parameter: { amount: c.payload.amount, assetId: c.payload.kda, toAddress: c.payload.receiver } })),
      ...(b.data && b.data.length ? { data: b.data } : {})
    });
    if (holdIndexing) held.add(hash);
    return send(res, 200, { data: { txsHashes: [hash] }, error: "", code: "successful" });
  }
  const m = url.pathname.match(/^\/v1\.0\/transaction\/([0-9a-f]{64})$/);
  if (m) {
    if (!chain.has(m[1]) || held.has(m[1])) return send(res, 404, { data: null, error: "transaction not found", code: "internal_issue" });
    return send(res, 200, { data: { transaction: chain.get(m[1]) }, error: "", code: "successful" });
  }
  return send(res, 404, { error: "not found" });
}).listen(8788, "127.0.0.1");

console.log("worker on :8787, klever stand-in on :8788, D1 file", DB_FILE);
console.log(JSON.stringify(Object.fromEntries(Object.entries(wallets).map(([n, w]) => [n, w.address]))));
