const ALLOWED_ORIGINS = new Set([
  "https://elder41.github.io",
  "https://savo-legends.pages.dev"
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const u = new URL(origin);
    return u.protocol === "https:" &&
      u.hostname.endsWith(".savo-legends.pages.dev");
  } catch {
    return false;
  }
}

const CORS_BASE = {
  "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = { ...CORS_BASE };
  if (isAllowedOrigin(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function ensureSchema(db) {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS savo_chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_key TEXT NOT NULL DEFAULT 'campfire-main',
      display_name TEXT NOT NULL,
      wallet_address TEXT,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )
  `).run();

  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_savo_chat_room_id
    ON savo_chat_messages(room_key, id)
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS savo_chat_rate_limits (
      ip_hash TEXT PRIMARY KEY,
      window_started INTEGER NOT NULL,
      message_count INTEGER NOT NULL
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS savo_auth_nonces (
      nonce TEXT PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      message TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS players (
      wallet_address TEXT PRIMARY KEY,
      display_name TEXT,
      selected_hero TEXT NOT NULL DEFAULT 'Zarion',
      level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
      xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
      wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS player_inventory (
      wallet_address TEXT PRIMARY KEY,
      crystals INTEGER NOT NULL DEFAULT 0 CHECK (crystals >= 0),
      potions INTEGER NOT NULL DEFAULT 0 CHECK (potions >= 0),
      materials INTEGER NOT NULL DEFAULT 0 CHECK (materials >= 0),
      hero_shards INTEGER NOT NULL DEFAULT 0 CHECK (hero_shards >= 0),
      relics INTEGER NOT NULL DEFAULT 0 CHECK (relics >= 0),
      common_chests INTEGER NOT NULL DEFAULT 0 CHECK (common_chests >= 0),
      rare_chests INTEGER NOT NULL DEFAULT 0 CHECK (rare_chests >= 0),
      epic_chests INTEGER NOT NULL DEFAULT 0 CHECK (epic_chests >= 0),
      legendary_chests INTEGER NOT NULL DEFAULT 0 CHECK (legendary_chests >= 0)
    )
  `).run();

  // Shared Trade Hall. Offered items are held by the server (removed from the seller's
  // progress) while the offer is open.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS market_offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_wallet TEXT NOT NULL,
      give_item TEXT NOT NULL,
      give_amount INTEGER NOT NULL CHECK (give_amount > 0),
      want_item TEXT NOT NULL,
      want_amount INTEGER NOT NULL CHECK (want_amount > 0),
      status TEXT NOT NULL DEFAULT 'open',
      buyer_wallet TEXT,
      fee INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      closed_at TEXT
    )
  `).run();
  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_market_offers_status ON market_offers(status, id)
  `).run();
  // Each market write runs as one D1 batch (a single transaction). A guard row that fails this
  // CHECK aborts and rolls back the whole batch, so a trade is applied completely or not at all.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS market_guard (ok INTEGER NOT NULL CHECK (ok = 1))
  `).run();

  // KLV market: materials held by the server, paid in KLV directly from the buyer's wallet to the
  // seller (and the fee to the game's fee wallet). The game never holds KLV.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS klv_offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_wallet TEXT NOT NULL,
      give_item TEXT NOT NULL,
      give_amount INTEGER NOT NULL CHECK (give_amount > 0),
      price_units INTEGER NOT NULL CHECK (price_units > 0),
      status TEXT NOT NULL DEFAULT 'open',
      buyer_wallet TEXT,
      tx_hash TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      closed_at TEXT
    )
  `).run();
  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_klv_offers_status ON klv_offers(status, id)
  `).run();
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS klv_reservations (
      id TEXT PRIMARY KEY,
      offer_id INTEGER NOT NULL,
      buyer_wallet TEXT NOT NULL,
      seller_wallet TEXT NOT NULL,
      seller_units INTEGER NOT NULL,
      fee_wallet TEXT NOT NULL,
      fee_units INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    )
  `).run();
  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_klv_reservations_offer ON klv_reservations(offer_id, status, expires_at)
  `).run();
  // Every blockchain transaction accepted by ANY payment system (KLV market, shop, ...). A hash
  // can be recorded here only once, so one payment can never be claimed twice anywhere.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS used_payments (
      tx_hash TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      reference TEXT NOT NULL,
      wallet TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS shop_orders (
      id TEXT PRIMARY KEY,
      wallet TEXT NOT NULL,
      product TEXT NOT NULL,
      price_units INTEGER NOT NULL,
      receiver TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      tx_hash TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      delivered_at TEXT
    )
  `).run();
  await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_shop_orders_wallet ON shop_orders(wallet, status)
  `).run();
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS klv_payments (
      tx_hash TEXT PRIMARY KEY,
      reservation_id TEXT NOT NULL,
      offer_id INTEGER NOT NULL,
      buyer_wallet TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
}

async function hashClientIp(ip) {
  const bytes = new TextEncoder().encode(ip || "unknown");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function checkChatRateLimit(db, request, scope = "chat", maxMessages = 8) {
  const clientIp = request.headers.get("CF-Connecting-IP");
  const ipHash = await hashClientIp(scope === "chat" ? clientIp : scope + ":" + clientIp);
  const now = Math.floor(Date.now() / 1000);
  const windowSeconds = 60;

  const row = await db.prepare(
    "SELECT window_started, message_count FROM savo_chat_rate_limits WHERE ip_hash = ?"
  ).bind(ipHash).first();

  if (!row || now - Number(row.window_started) >= windowSeconds) {
    await db.prepare(
      "INSERT INTO savo_chat_rate_limits (ip_hash, window_started, message_count) VALUES (?, ?, 1) ON CONFLICT(ip_hash) DO UPDATE SET window_started = excluded.window_started, message_count = 1"
    ).bind(ipHash, now).run();
    return { allowed: true };
  }

  if (Number(row.message_count) >= maxMessages) return { allowed: false };

  await db.prepare(
    "UPDATE savo_chat_rate_limits SET message_count = message_count + 1 WHERE ip_hash = ?"
  ).bind(ipHash).run();
  return { allowed: true };
}


const ALLOWED_HEROES = new Set(["Zarion", "Aquaria", "Terrak", "Zephir", "Solarius", "Noctaris"]);
const SESSION_ISSUER = "savo-legends";
const SESSION_AUDIENCE = "savo-legends-player";

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

// Short public tag for a wallet, shown next to chat names (for example "klv1x6…du7s").
function walletTag(address) {
  if (!address || typeof address !== "string") return null;
  return address.slice(0, 6) + "…" + address.slice(-4);
}
// The name a chat message shows: for a message with a wallet, the latest name that wallet used.
const CHAT_CURRENT_NAME = "COALESCE((SELECT n.display_name FROM savo_chat_messages n WHERE n.wallet_address = m.wallet_address ORDER BY n.id DESC LIMIT 1), m.display_name)";
async function chatDefaultName(db, wallet) {
  const fallback = "Player-" + wallet.slice(-6).toUpperCase();
  const last = await db.prepare(
    "SELECT display_name FROM savo_chat_messages WHERE wallet_address = ? ORDER BY id DESC LIMIT 1"
  ).bind(wallet).first();
  if (last && last.display_name) return last.display_name;
  let name = "";
  try {
    const profile = await db.prepare("SELECT username FROM players WHERE wallet_address = ?").bind(wallet).first();
    name = String((profile && profile.username) || "").trim().replace(/[<>]/g, "").slice(0, 24);
  } catch { name = ""; } // a database without a players.username column: use the fallback
  if (name.length < 2 || /^player$/i.test(name) || /^klv1[0-9a-z]{6,}/i.test(name)) return fallback;
  const taken = await db.prepare(
    "SELECT 1 FROM savo_chat_messages WHERE lower(display_name) = lower(?) AND wallet_address IS NOT NULL AND wallet_address <> ? LIMIT 1"
  ).bind(name, wallet).first();
  return taken ? fallback : name;
}
function withWalletTag(row) {
  if (!row) return row;
  const { wallet_address, ...rest } = row;
  return { ...rest, wallet_tag: walletTag(wallet_address), verified: !!wallet_address };
}

async function verifyPlayerSession(request, env) {
  // Fail closed until a secure wallet-signature login flow issues these sessions.
  if (!env.PLAYER_SESSION_SECRET) return null;
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer ([A-Za-z0-9._-]+)$/);
  if (!match) return null;

  const parts = match[1].split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;

  try {
    const jwtHeader = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedHeader)));
    const claims = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedPayload)));
    if (jwtHeader.alg !== "HS256" || jwtHeader.typ !== "JWT") return null;

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.PLAYER_SESSION_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      decodeBase64Url(encodedSignature),
      new TextEncoder().encode(encodedHeader + "." + encodedPayload)
    );
    const now = Math.floor(Date.now() / 1000);
    if (!valid || claims.iss !== SESSION_ISSUER || claims.aud !== SESSION_AUDIENCE ||
        !Number.isInteger(claims.exp) || claims.exp <= now ||
        typeof claims.sub !== "string" || claims.sub.length < 20 || claims.sub.length > 128) {
      return null;
    }
    return { walletAddress: claims.sub };
  } catch {
    return null;
  }
}



// Keccak-256 with original Keccak padding (not NIST SHA3-256).
const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
];
const KECCAK_ROT = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39,
  41, 45, 15, 21, 8, 18, 2, 61, 56, 14
];
const MASK64 = (1n << 64n) - 1n;

function rotl64(x, n) {
  if (n === 0) return x;
  const k = BigInt(n);
  return ((x << k) | (x >> (64n - k))) & MASK64;
}

function keccakF1600(a) {
  for (let round = 0; round < 24; round++) {
    const c = new Array(5);
    for (let x = 0; x < 5; x++) c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
    for (let x = 0; x < 5; x++) {
      const d = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) a[y + x] ^= d;
    }
    const b = new Array(25);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(a[x + 5 * y], KECCAK_ROT[x + 5 * y]);
      }
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 25; y += 5) {
        a[y + x] = b[y + x] ^ ((~b[y + (x + 1) % 5] & MASK64) & b[y + (x + 2) % 5]);
      }
    }
    a[0] ^= KECCAK_RC[round];
  }
}

function keccak256(input) {
  const rate = 136;
  const padded = new Uint8Array(Math.ceil((input.length + 1) / rate) * rate);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const state = new Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let j = 7; j >= 0; j--) lane = (lane << 8n) | BigInt(padded[offset + i * 8 + j]);
      state[i] ^= lane;
    }
    keccakF1600(state);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = state[i];
    for (let j = 0; j < 8; j++) {
      out[i * 8 + j] = Number(lane & 0xffn);
      lane >>= 8n;
    }
  }
  return out;
}

function kleverMessageDigest(messageBytes) {
  const prefix = new TextEncoder().encode("\x17Klever Signed Message:\n");
  const length = new TextEncoder().encode(String(messageBytes.length));
  const data = new Uint8Array(prefix.length + length.length + messageBytes.length);
  data.set(prefix, 0);
  data.set(length, prefix.length);
  data.set(messageBytes, prefix.length + length.length);
  return keccak256(data);
}

const SESSION_TTL_SECONDS = 6 * 60 * 60;
const AUTH_CHALLENGE_TTL_SECONDS = 5 * 60;
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp) {
  const out = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

function decodeKleverAddress(address) {
  if (typeof address !== "string" || address.length < 20 || address.length > 128) return null;
  if (address !== address.toLowerCase()) return null;
  const pos = address.lastIndexOf("1");
  if (pos < 1 || pos + 7 > address.length) return null;
  const hrp = address.slice(0, pos);
  if (hrp !== "klv") return null;
  const data = [];
  for (const ch of address.slice(pos + 1)) {
    const v = BECH32_CHARSET.indexOf(ch);
    if (v === -1) return null;
    data.push(v);
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...data]) !== 1) return null;
  let acc = 0, bits = 0;
  const out = [];
  for (const w of data.slice(0, -6)) {
    acc = (acc << 5) | w;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits >= 5 || acc !== 0) return null;
  return out.length === 32 ? new Uint8Array(out) : null;
}

function base64UrlEncode(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Klever Wallet versions write the sign-in signature in different ways (hex, base64, base64url, with spaces or line breaks,
// inside JSON, or with the 32-byte public key next to the 64-byte signature). Each reading is only a candidate:
// a candidate counts only when the Ed25519 check against the wallet's own public key passes, so accepting more
// ways to write it does not accept anything that is not a real signature by that wallet.
const SIGNATURE_MAX_CANDIDATES = 8;
function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
function signatureCandidates(value) {
  const out = [], seen = new Set();
  const add = bytes => {
    if (!bytes) return;
    const list = bytes.length === 64 ? [bytes]
      : bytes.length === 96 ? [bytes.slice(0, 64), bytes.slice(32)]
      : bytes.length === 128 ? [bytes.slice(0, 64), bytes.slice(64)]   // the signature next to 64 more bytes
      : [];
    for (const b of list) {
      const key = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
      if (!seen.has(key) && out.length < SIGNATURE_MAX_CANDIDATES) { seen.add(key); out.push(b); }
    }
  };
  const fromText = (text, depth) => {
    if (text.length > 1024) return;
    const trimmed = text.trim();
    if (depth < 3 && (trimmed.startsWith("{") || trimmed.startsWith("\""))) {
      try { fromValue(JSON.parse(trimmed), depth + 1); } catch {}
    }
    const v = trimmed.replace(/\s+/g, "");
    const hex = v.replace(/^0x/i, "");
    if (/^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0) decoded(hexToBytes(hex), depth);
    if (/^[A-Za-z0-9+/_-]+=*$/.test(v)) { try { decoded(decodeBase64Url(v.replace(/=+$/, "")), depth); } catch {} }
  };
  // Decoded bytes are a candidate; when they are themselves readable text (Klever Wallet on Android sends the
  // hex signature encoded again as base64: 172 characters), that text is read once more.
  const decoded = (bytes, depth) => {
    add(bytes);
    if (depth < 3 && bytes.length >= 64 && bytes.length <= 768 && bytes.every(b => b >= 0x20 && b <= 0x7e)) {
      fromText(String.fromCharCode(...bytes), depth + 1);
    }
  };
  const fromValue = (x, depth) => {
    if (typeof x === "string") return fromText(x, depth);
    if (Array.isArray(x)) {
      if ((x.length === 64 || x.length === 96) && x.every(n => Number.isInteger(n) && n >= 0 && n < 256)) add(Uint8Array.from(x));
      return;
    }
    if (x && typeof x === "object" && depth < 3) {
      for (const k of ["signature", "sig", "signedMessage", "data", "result"]) if (k in x) fromValue(x[k], depth + 1);
    }
  };
  fromValue(value, 0);
  return out;
}
// A description of a signature the server could not read, for the logs: its type, length and kinds of characters,
// never the signature itself.
function signatureShape(value) {
  if (typeof value !== "string") return { type: Array.isArray(value) ? "array" : value === null ? "null" : typeof value, length: Array.isArray(value) ? value.length : 0 };
  const kinds = [];
  if (/[0-9]/.test(value)) kinds.push("digits");
  if (/[a-f]/.test(value)) kinds.push("a-f");
  if (/[g-z]/.test(value)) kinds.push("g-z");
  if (/[A-Z]/.test(value)) kinds.push("A-Z");
  if (/[+/=]/.test(value)) kinds.push("+/=");
  if (/[-_]/.test(value)) kinds.push("-_");
  if (/\s/.test(value)) kinds.push("spaces");
  if (/[{}":,\[\]]/.test(value)) kinds.push("json-like");
  if (/[^\x20-\x7e\s]/.test(value)) kinds.push("other");
  // how many bytes it makes when read as base64 or hex (still no content)
  let base64Bytes = null, hexBytes = null;
  const v = value.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/_-]+=*$/.test(v)) { try { base64Bytes = decodeBase64Url(v.replace(/=+$/, "")).length; } catch {} }
  if (/^(0x)?[0-9a-fA-F]+$/i.test(v) && v.replace(/^0x/i, "").length % 2 === 0) hexBytes = v.replace(/^0x/i, "").length / 2;
  return { type: "string", length: value.length, kinds, prefix0x: /^\s*0x/i.test(value), base64Bytes, hexBytes };
}

async function signPlayerSession(env, walletAddress) {
  const enc = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = base64UrlEncode(enc.encode(JSON.stringify({
    iss: SESSION_ISSUER,
    aud: SESSION_AUDIENCE,
    sub: walletAddress,
    iat: now,
    exp: now + SESSION_TTL_SECONDS
  })));
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(env.PLAYER_SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(header + "." + payload)));
  return header + "." + payload + "." + base64UrlEncode(signature);
}

async function readSmallJson(request) {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 2048) return { error: "Request too large.", status: 413 };
  try {
    const body = await request.json();
    if (!body || typeof body !== "object") return { error: "Invalid JSON body.", status: 400 };
    return { body };
  } catch {
    return { error: "Invalid JSON body.", status: 400 };
  }
}

async function handleAuthChallenge(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const limit = await checkChatRateLimit(env.DB, request, "auth-challenge", 10);
  if (!limit.allowed) {
    return json(request, { ok: false, error: "Too many sign-in attempts. Please wait one minute." }, 429);
  }
  const parsed = await readSmallJson(request);
  if (parsed.error) return json(request, { ok: false, error: parsed.error }, parsed.status);
  const wallet = String(parsed.body.walletAddress || "").trim();
  if (!decodeKleverAddress(wallet)) {
    return json(request, { ok: false, error: "Invalid Klever wallet address." }, 400);
  }
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + AUTH_CHALLENGE_TTL_SECONDS;
  const nonceBytes = crypto.getRandomValues(new Uint8Array(16));
  const nonce = Array.from(nonceBytes, b => b.toString(16).padStart(2, "0")).join("");
  const message = [
    "SAVO LEGENDS sign-in",
    "Wallet: " + wallet,
    "Nonce: " + nonce,
    "Expires: " + new Date(expiresAt * 1000).toISOString(),
    "Signing only proves you own this wallet. It does not move funds."
  ].join("\n");
  await env.DB.prepare("DELETE FROM savo_auth_nonces WHERE expires_at < ?").bind(now - 3600).run();
  await env.DB.prepare(
    "INSERT INTO savo_auth_nonces (nonce, wallet_address, message, expires_at, used) VALUES (?, ?, ?, ?, 0)"
  ).bind(nonce, wallet, message, expiresAt).run();
  return json(request, { ok: true, nonce, message, expiresAt });
}

async function handleAuthVerify(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const limit = await checkChatRateLimit(env.DB, request, "auth-verify", 20);
  if (!limit.allowed) {
    return json(request, { ok: false, error: "Too many sign-in attempts. Please wait one minute." }, 429);
  }
  const parsed = await readSmallJson(request);
  if (parsed.error) return json(request, { ok: false, error: parsed.error }, parsed.status);

  const wallet = String(parsed.body.walletAddress || "").trim();
  const nonce = String(parsed.body.nonce || "").trim();
  const publicKey = decodeKleverAddress(wallet);
  const signatures = signatureCandidates(parsed.body.signature);
  if (!publicKey || !/^[a-f0-9]{32}$/.test(nonce)) {
    return json(request, { ok: false, error: "Invalid sign-in request." }, 400);
  }
  if (!signatures.length) {
    console.warn("SAVO LEGENDS sign-in: signature format not recognized", JSON.stringify(signatureShape(parsed.body.signature)));
    return json(request, { ok: false, error: "Signature format not recognized." }, 400);
  }

  const row = await env.DB.prepare(
    "SELECT wallet_address, message, expires_at, used FROM savo_auth_nonces WHERE nonce = ?"
  ).bind(nonce).first();
  const now = Math.floor(Date.now() / 1000);
  if (!row || row.wallet_address !== wallet || Number(row.used) !== 0 || Number(row.expires_at) <= now) {
    return json(request, { ok: false, error: "Sign-in challenge is invalid, expired or already used." }, 401);
  }

  let valid = false;
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
    const messageBytes = new TextEncoder().encode(row.message);
    const candidates = [kleverMessageDigest(messageBytes), messageBytes];
    check: for (const signature of signatures) {
      for (const candidate of candidates) {
        if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature, candidate)) {
          valid = true;
          break check;
        }
      }
    }
  } catch (error) {
    console.error("SAVO LEGENDS signature check error:", error);
  }
  if (!valid) {
    console.warn("SAVO LEGENDS sign-in: signature not verified", JSON.stringify(signatureShape(parsed.body.signature)));
    return json(request, { ok: false, error: "Wallet signature could not be verified." }, 401);
  }

  const claimed = await env.DB.prepare(
    "UPDATE savo_auth_nonces SET used = 1 WHERE nonce = ? AND wallet_address = ? AND used = 0 AND expires_at > ?"
  ).bind(nonce, wallet, now).run();
  if (!claimed.meta || claimed.meta.changes !== 1) {
    return json(request, { ok: false, error: "Sign-in challenge is invalid, expired or already used." }, 401);
  }

  const token = await signPlayerSession(env, wallet);
  return json(request, { ok: true, token, expiresIn: SESSION_TTL_SECONDS });
}

const PROGRESS_MAX_BYTES = 8192;
const PROGRESS_HEROES = ["Zarion", "Aquaria", "Terrak", "Zephir", "Solarius", "Noctaris"];

function progressInt(value, max) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0;
}

function sanitizeProgress(raw) {
  if (!raw || typeof raw !== "object") return null;
  const big = 1000000000;
  const out = {
    level: Math.max(1, progressInt(raw.level, 1000)),
    xp: progressInt(raw.xp, 99),
    wins: progressInt(raw.wins, big),
    crystals: progressInt(raw.crystals, big),
    potions: progressInt(raw.potions, big),
    materials: progressInt(raw.materials, big),
    shards: progressInt(raw.shards, big),
    relics: progressInt(raw.relics, big),
    chests: {},
    miners: {},
    heroLevels: {},
    miningStats: {}
  };
  const chests = raw.chests || {};
  for (const k of ["common", "rare", "epic", "legendary"]) out.chests[k] = progressInt(chests[k], big);
  const miners = raw.miners || {};
  for (const k of ["stone", "copper", "iron", "crystal"]) out.miners[k] = progressInt(miners[k], big);
  // Stage 2 materials (Purple Crystals, Gold Ore, Rare Gems): server-only for now.
  for (const k of SPECIAL_MATERIALS) out.miners[k] = progressInt(miners[k], big);
  out.miners.pickaxe = Math.max(1, Math.min(4, progressInt(miners.pickaxe, 4)));
  // Number of pickaxes owned (bought or earned). Independent of the pickaxe level above.
  out.miners.pickaxeCount = progressInt(miners.pickaxeCount, big);
  const bonus = raw.miningBonus || {};
  out.miningBonus = {
    day: typeof bonus.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(bonus.day) ? bonus.day : "",
    extra: progressInt(bonus.extra, big)
  };
  const heroLevels = raw.heroLevels || {};
  for (const name of PROGRESS_HEROES) out.heroLevels[name] = Math.max(1, Math.min(10, progressInt(heroLevels[name], 10)));
  const stats = raw.miningStats || {};
  out.miningStats.actions = progressInt(stats.actions, big);
  out.miningStats.total = progressInt(stats.total, big);
  // Distinct UTC days with at least one active mining action (server-only). Wallets that mined before
  // this counter existed start at 1.
  out.miningStats.days = stats.days === undefined ? (out.miningStats.actions > 0 ? 1 : 0) : progressInt(stats.days, big);
  out.battleStartedAt = progressInt(raw.battleStartedAt, 10000000000000);
  // Today's active mining (Stage 2): server-only counters, reset every UTC day.
  const daily = raw.daily || {};
  out.daily = {
    day: typeof daily.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(daily.day) ? daily.day : "",
    mineActions: progressInt(daily.mineActions, big),
    mineXp: progressInt(daily.mineXp, big)
  };
  // Rewarded battle wins today (server-only, reset every UTC day).
  const bd = raw.battleDaily || {};
  out.battleDaily = {
    day: typeof bd.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(bd.day) ? bd.day : "",
    rewarded: progressInt(bd.rewarded, big)
  };
  // Pixel Arena (server-only): today's prizes already given (one bit per rival), rivals beaten in the
  // current run, and the open fight, if any.
  out.arena = sanitizeArena(raw.arena);
  // Starter items (server-only): what a brand-new wallet received on its first upload. They can be
  // played with, but never offered, paid or transferred on any market. Never more than the player holds.
  const lk = raw.locked || {};
  const lc = lk.chests || {};
  out.locked = { chests: {} };
  for (const k of LOCKABLE_MATERIALS) out.locked[k] = progressInt(lk[k], big);
  for (const t of CHEST_TYPES) out.locked.chests[t] = progressInt(lc[t], big);
  // Wallets that already played before these protections (no starter-lock record yet, 30+ active
  // mining actions) keep market access instead of waiting for new verified days. Decided once, then
  // kept by the server; new wallets never get it.
  out.marketGrandfathered = raw.marketGrandfathered === undefined
    ? raw.locked === undefined && out.miningStats.actions >= 30
    : raw.marketGrandfathered === true;
  out.marketOffers = [];
  if (Array.isArray(raw.marketOffers)) {
    for (const offer of raw.marketOffers.slice(0, 50)) {
      if (!offer || !["stone", "copper", "iron", "crystal"].includes(offer.material)) continue;
      const quantity = progressInt(offer.quantity, big);
      const price = progressInt(offer.price, big);
      if (quantity < 1 || price < 1) continue;
      out.marketOffers.push({ id: String(offer.id || "").slice(0, 32), material: offer.material, quantity, price });
    }
  }
  clampLocks(out);
  return out;
}

const LOCKABLE_MATERIALS = ["stone", "copper", "iron", "crystal"];
const CHEST_TYPES = ["common", "rare", "epic", "legendary"];
// Keeps every starter lock within what the player holds, counting items parked in the old local
// offer list too: moving starter items there and back must never shrink the lock.
function clampLocks(progress) {
  const parked = offerTotals(progress);
  for (const k of LOCKABLE_MATERIALS) progress.locked[k] = Math.max(0, Math.min(progress.locked[k], progress.miners[k] + parked[k]));
  for (const t of CHEST_TYPES) progress.locked.chests[t] = Math.max(0, Math.min(progress.locked.chests[t], progress.chests[t]));
}
// Spends materials in a game action (training, forge): starter items are used first.
function spendMaterials(progress, cost) {
  for (const k of Object.keys(cost)) {
    progress.miners[k] -= cost[k];
    progress.locked[k] = Math.max(0, progress.locked[k] - cost[k]);
  }
  progress.crystals = progress.miners.crystal;
}
// What may leave the wallet on a market: everything except starter items.
function tradeableCount(progress, item) {
  return Math.max(0, itemCount(progress, item) - (progress.locked[item] || 0));
}

const PICKAXE_MULT = [1, 2, 3, 5];
const PICKAXE_UPGRADE_COST = {
  2: { stone: 12, copper: 6, iron: 0 },
  3: { stone: 20, copper: 12, iron: 8 },
  4: { stone: 30, copper: 20, iron: 15 }
};

function offerTotals(progress) {
  const totals = { stone: 0, copper: 0, iron: 0, crystal: 0 };
  for (const offer of progress.marketOffers || []) totals[offer.material] += offer.quantity;
  return totals;
}

// Progress can only GROW through the server action endpoints (mine, chest, battle, hero, forge).
// Saving may spend or reserve items, never add them.
function enforceServerAuthority(next, prev) {
  if (!prev) return next;
  const prevTotals = offerTotals(prev);
  const nextTotals = offerTotals(next);
  for (const k of ["stone", "copper", "iron", "crystal"]) {
    const excess = next.miners[k] + nextTotals[k] - (prev.miners[k] + prevTotals[k]);
    if (excess > 0) next.miners[k] = Math.max(0, next.miners[k] - excess);
  }
  next.crystals = next.miners.crystal;
  next.miners.pickaxe = prev.miners.pickaxe;
  // Pickaxe count and the daily bonus counter only change through server actions.
  next.miners.pickaxeCount = prev.miners.pickaxeCount;
  // New materials only change through server actions (nothing spends them yet), so an upload from a
  // page that does not know them can never erase them.
  for (const k of SPECIAL_MATERIALS) next.miners[k] = prev.miners[k];
  next.miningBonus = { ...prev.miningBonus };

  // Level, XP, wins and hero levels only change through server actions, never through a
  // progress upload: an upload can neither raise them (no free progression) nor lower them
  // (a stale or faulty client cannot erase a player's progression).
  next.level = prev.level;
  next.xp = prev.xp;
  next.wins = prev.wins;
  for (const k of ["potions", "materials", "shards", "relics"]) {
    next[k] = Math.min(next[k], prev[k]);
  }
  for (const k of ["common", "rare", "epic", "legendary"]) {
    next.chests[k] = Math.min(next.chests[k], prev.chests[k]);
  }
  for (const name of PROGRESS_HEROES) {
    next.heroLevels[name] = prev.heroLevels[name];
  }
  next.miningStats.actions = prev.miningStats.actions;
  next.miningStats.total = prev.miningStats.total;
  next.miningStats.days = prev.miningStats.days;
  next.battleStartedAt = prev.battleStartedAt;
  next.daily = { ...prev.daily };
  next.battleDaily = { ...prev.battleDaily };
  next.arena = sanitizeArena(prev.arena);
  // Starter locks only change through server actions; an upload that spends items shrinks them.
  next.locked = { ...prev.locked, chests: { ...prev.locked.chests } };
  clampLocks(next);
  next.marketGrandfathered = prev.marketGrandfathered;
  return next;
}

// A wallet's very first upload (no server row yet) cannot be checked against a previous state,
// so it is limited to modest "starter" caps. Anything above must be earned through server actions.
const INITIAL_CAPS = { level: 5, wins: 50, crystals: 100, potions: 10, materials: 50, shards: 20, relics: 5, chest: 5, stone: 300, copper: 200, iron: 100, pickaxe: 2, hero: 3 };
function capInitialProgress(next) {
  const c = INITIAL_CAPS;
  next.level = Math.min(next.level, c.level);
  next.xp = Math.min(next.xp, 99);
  next.wins = Math.min(next.wins, c.wins);
  next.potions = Math.min(next.potions, c.potions);
  next.materials = Math.min(next.materials, c.materials);
  next.shards = Math.min(next.shards, c.shards);
  next.relics = Math.min(next.relics, c.relics);
  for (const k of ["common", "rare", "epic", "legendary"]) next.chests[k] = Math.min(next.chests[k], c.chest);
  next.miners.stone = Math.min(next.miners.stone, c.stone);
  next.miners.copper = Math.min(next.miners.copper, c.copper);
  next.miners.iron = Math.min(next.miners.iron, c.iron);
  next.miners.crystal = Math.min(next.miners.crystal, c.crystals);
  next.crystals = next.miners.crystal;
  next.miners.pickaxe = Math.min(next.miners.pickaxe, c.pickaxe);
  next.miners.pickaxeCount = 0;
  for (const k of SPECIAL_MATERIALS) next.miners[k] = 0;
  next.miningBonus = { day: "", extra: 0 };
  for (const name of PROGRESS_HEROES) next.heroLevels[name] = Math.min(next.heroLevels[name], c.hero);
  next.miningStats.actions = 0;
  next.miningStats.total = 0;
  next.miningStats.days = 0;
  next.battleStartedAt = 0;
  next.marketOffers = [];
  next.daily = { day: "", mineActions: 0, mineXp: 0 };
  next.battleDaily = { day: "", rewarded: 0 };
  next.arena = sanitizeArena(null);
  // Everything a new wallet starts with is a starter item: usable in the game, never tradeable.
  next.locked = { chests: {} };
  for (const k of LOCKABLE_MATERIALS) next.locked[k] = next.miners[k];
  for (const t of CHEST_TYPES) next.locked.chests[t] = next.chests[t];
  next.marketGrandfathered = false;
  return next;
}

function randomFloat() {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0] / 4294967296;
}

// Stage 2 materials. Gold and Diamond pickaxes (levels 3 and 4) can find Purple Crystals and Gold
// Ore; only Diamond finds Rare Gems, rarely. OFF unless NEW_MATERIALS_ENABLED is "true" (or
// NEW_MATERIALS_TEST_WALLETS lists test wallets). Never affected by the pickaxe count bonus.
const SPECIAL_MATERIALS = ["purple", "gold", "gem"];
function materialsConfig(env) {
  const testWallets = (typeof env.NEW_MATERIALS_TEST_WALLETS === "string" ? env.NEW_MATERIALS_TEST_WALLETS : "")
    .split(",").map(w => w.trim()).filter(w => decodeKleverAddress(w));
  const enabled = env.NEW_MATERIALS_ENABLED === "true";
  return { enabled, openFor: wallet => enabled || (!!wallet && testWallets.includes(wallet)) };
}
function rollSpecialDrops(pickaxe) {
  const lv = Math.min(Math.max(pickaxe, 1), 4);
  return {
    purple: lv >= 3 && randomFloat() < (lv === 4 ? 0.2 : 0.12) ? 1 : 0,
    gold: lv >= 3 && randomFloat() < (lv === 4 ? 0.15 : 0.08) ? 1 : 0,
    gem: lv === 4 && randomFloat() < 0.02 ? 1 : 0
  };
}
function rollMiningDrops(pickaxe) {
  const mult = PICKAXE_MULT[Math.min(Math.max(pickaxe, 1), 4) - 1];
  const stone = 1 + Math.floor(randomFloat() * 3) * mult;
  const copper = randomFloat() < 0.72 ? Math.max(1, Math.floor(randomFloat() * 2) * mult) : 0;
  const iron = pickaxe >= 2 && randomFloat() < 0.4 ? Math.max(1, mult) : 0;
  const crystal = pickaxe >= 3 && randomFloat() < 0.22 ? 1 : 0;
  return { stone, copper, iron, crystal };
}

// The four Savore Caves. A cave only changes WHICH common material a dig gives: some of the stone units become copper or
// iron, one for one, so a dig is worth the same number of units everywhere. Crystals and rare finds never change.
// lv: player level needed; pickaxe: pickaxe level needed (3 gold, 4 diamond). copper/iron: chance for each stone unit.
const MINE_CAVES = [
  { name: "Blue Stone Mine", lv: 1, pickaxe: 1, copper: 0, iron: 0 },
  { name: "Ruby Depths", lv: 5, pickaxe: 1, copper: 0.35, iron: 0 },
  { name: "Amethyst Cavern", lv: 10, pickaxe: 3, copper: 0.3, iron: 0.15 },
  { name: "Gold Temple", lv: 20, pickaxe: 4, copper: 0.3, iron: 0.3 }
];
const caveOpenFor = (cave, progress) => progress.level >= cave.lv && progress.miners.pickaxe >= cave.pickaxe;
function caveDrops(cave, drops) {
  const out = { ...drops };
  for (let i = 0; i < drops.stone; i++) {
    const r = randomFloat();
    if (r < cave.copper) { out.stone--; out.copper++; } else if (r < cave.copper + cave.iron) { out.stone--; out.iron++; }
  }
  return out;
}

// Mining bonus from the number of pickaxes (Phase 2, option A). Server-side only.
//   multiplier = min(MINING_BONUS_MAX, 1 + log10(1 + pickaxeCount))
// The bonus adds extra stone, copper and iron (never crystals) on top of the normal roll. The
// extra material a player can get from the bonus is capped per UTC day (MINING_BONUS_DAILY_CAP);
// after that, mining continues at the normal rate for the pickaxe level.
function miningBonusConfig(env) {
  const max = env && env.MINING_BONUS_MAX !== undefined && env.MINING_BONUS_MAX !== "" ? Number(env.MINING_BONUS_MAX) : 4;
  const cap = env && env.MINING_BONUS_DAILY_CAP !== undefined && env.MINING_BONUS_DAILY_CAP !== "" ? Number(env.MINING_BONUS_DAILY_CAP) : 1000;
  return {
    max: Number.isFinite(max) && max >= 1 && max <= 10 ? max : 4,
    dailyCap: Number.isSafeInteger(cap) && cap >= 0 && cap <= 1000000 ? cap : 1000
  };
}
function miningMultiplier(count, max) {
  return Math.min(max, 1 + Math.log10(1 + Math.max(0, count)));
}
function utcDay(nowMs) { return new Date(nowMs).toISOString().slice(0, 10); }
// Returns the extra drops and updates progress.miningBonus. Fractions round up or down at random
// with the right odds, so the average matches the multiplier exactly.
function applyMiningBonus(progress, drops, cfg, nowMs) {
  const extra = { stone: 0, copper: 0, iron: 0 };
  const day = utcDay(nowMs);
  if (progress.miningBonus.day !== day) progress.miningBonus = { day, extra: 0 };
  const mult = miningMultiplier(progress.miners.pickaxeCount, cfg.max);
  let budget = Math.max(0, cfg.dailyCap - progress.miningBonus.extra);
  if (mult <= 1 || budget <= 0) return { extra, multiplier: mult, capped: budget <= 0 && mult > 1 };
  for (const k of ["stone", "copper", "iron"]) {
    const exact = drops[k] * (mult - 1);
    let n = Math.floor(exact) + (randomFloat() < exact - Math.floor(exact) ? 1 : 0);
    n = Math.min(n, budget);
    extra[k] = n;
    budget -= n;
  }
  progress.miningBonus.extra += extra.stone + extra.copper + extra.iron;
  return { extra, multiplier: mult, capped: progress.miningBonus.extra >= cfg.dailyCap };
}

// Active mining actions needed on one UTC day for that day to count (MINING_DAY_MIN_ACTIONS,
// default 10; never above the daily mining limit when one is set).
function miningDayThreshold(env, s2) {
  const n = envInt(env, "MINING_DAY_MIN_ACTIONS", 10, 1000) || 1;
  return s2 && s2.dailyLimit > 0 ? Math.min(n, s2.dailyLimit) : n;
}
async function handlePlayerMine(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);
  const wallet = session.walletAddress;

  const limit = await checkChatRateLimit(env.DB, request, "mine", 40);
  if (!limit.allowed) return json(request, { ok: false, error: "Mining too fast. Wait a moment." }, 429);

  // Which cave (0 to 3). Without it, or from an older page, the first cave.
  let caveId = 0;
  const text = await request.text();
  if (text.length > 256) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { const b = JSON.parse(text); if (b && b.cave !== undefined) caveId = b.cave; } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
  if (!Number.isInteger(caveId) || caveId < 0 || caveId >= MINE_CAVES.length) return json(request, { ok: false, error: "Unknown cave." }, 400);
  const cave = MINE_CAVES[caveId];

  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      "SELECT progress_json, version FROM player_progress WHERE wallet_address = ?"
    ).bind(wallet).first();
    let progress = null;
    try { progress = row ? sanitizeProgress(JSON.parse(row.progress_json)) : null; } catch {}
    if (!progress) return json(request, { ok: false, error: "Sync your progress first." }, 409);
    if (!caveOpenFor(cave, progress)) return json(request, { ok: false, error: cave.name + " is still locked." }, 403);

    // Stage 2: daily active-mining counter, optional daily limit, and mining XP.
    const s2 = stage2Config(env);
    const today = utcDay(Date.now());
    if (progress.daily.day !== today) progress.daily = { day: today, mineActions: 0, mineXp: 0 };
    if (s2.dailyLimit > 0 && progress.daily.mineActions >= s2.dailyLimit) {
      return json(request, { ok: false, limitReached: true, error: "Daily mining limit reached. Come back tomorrow, or let your miners work in a mining cycle." }, 429);
    }
    progress.daily.mineActions += 1;
    // A UTC day counts as a verified mining day once that day's active mining reaches the threshold
    // (counted by the server, once per day). Days follow the server clock: three days cannot be made
    // in a few minutes.
    if (progress.daily.mineActions === miningDayThreshold(env, s2)) progress.miningStats.days += 1;
    let xpGained = 0;
    if (s2.openFor(wallet) && progress.daily.mineActions % s2.xpEvery === 0 && progress.daily.mineXp < s2.xpDailyCap) {
      xpGained = 1;
      progress.daily.mineXp += 1;
      progress.xp += 1;
      while (progress.xp >= 100) { progress.xp -= 100; progress.level += 1; }
    }
    const base = caveDrops(cave, rollMiningDrops(progress.miners.pickaxe));
    const bonus = applyMiningBonus(progress, base, miningBonusConfig(env), Date.now());
    const drops = {
      stone: base.stone + bonus.extra.stone,
      copper: base.copper + bonus.extra.copper,
      iron: base.iron + bonus.extra.iron,
      crystal: base.crystal
    };
    progress.miners.stone += drops.stone;
    progress.miners.copper += drops.copper;
    progress.miners.iron += drops.iron;
    progress.miners.crystal += drops.crystal;
    progress.crystals = progress.miners.crystal;
    progress.miningStats.actions += 1;
    progress.miningStats.total += drops.stone + drops.copper + drops.iron + drops.crystal;
    const special = materialsConfig(env).openFor(wallet) ? rollSpecialDrops(progress.miners.pickaxe) : null;
    if (special) for (const k of SPECIAL_MATERIALS) progress.miners[k] += special[k];

    const result = await env.DB.prepare(
      "UPDATE player_progress SET progress_json = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE wallet_address = ? AND version = ?"
    ).bind(JSON.stringify(progress), wallet, row.version).run();
    if (result && result.meta && result.meta.changes === 1) {
      if (s2.dailyLimit > 0 && progress.daily.mineActions === s2.dailyLimit) await logRisk(env, request, wallet, "mining_daily_limit", "limit " + s2.dailyLimit);
      return json(request, {
        ok: true,
        drops,
        special,
        bonus: {
          multiplier: Math.round(bonus.multiplier * 100) / 100,
          extra: bonus.extra,
          todayExtra: progress.miningBonus.extra,
          dailyCap: miningBonusConfig(env).dailyCap,
          capped: bonus.capped
        },
        version: row.version + 1,
        miners: progress.miners,
        miningStats: progress.miningStats,
        daily: { actions: progress.daily.mineActions, limit: s2.dailyLimit || null, xpToday: progress.daily.mineXp, xpCap: s2.openFor(wallet) ? s2.xpDailyCap : 0, xpGained },
        level: progress.level,
        xp: progress.xp
      });
    }
  }
  return json(request, { ok: false, error: "Version conflict. Try again." }, 409);
}

const CHEST_TABLE = {
  common: [["crystals", 4, 8, 1], ["materials", 1, 2, 1], ["potions", 1, 1, 0.4]],
  rare: [["crystals", 10, 18, 1], ["materials", 2, 4, 1], ["potions", 1, 2, 1], ["shards", 1, 1, 0.55]],
  epic: [["crystals", 20, 35, 1], ["materials", 4, 7, 1], ["potions", 2, 3, 1], ["shards", 1, 2, 1], ["relics", 1, 1, 0.35]],
  legendary: [["crystals", 40, 60, 1], ["materials", 8, 12, 1], ["potions", 3, 5, 1], ["shards", 3, 5, 1], ["relics", 1, 1, 1]]
};
const MIN_BATTLE_MS = 5000;
// Rewarded battle wins per wallet per UTC day (BATTLE_REWARD_DAILY_LIMIT, default 50). Further wins
// still count as wins, without crystals, chests or XP.
function battleRewardLimit(env) { return cycleInt(env || {}, "BATTLE_REWARD_DAILY_LIMIT", 50, 1, 10000); }
const MAX_BATTLE_AGE_MS = 30 * 60 * 1000;

function randomIntBetween(min, max) {
  return Math.floor(randomFloat() * (max - min + 1)) + min;
}

function addCrystalsTo(progress, amount) {
  progress.miners.crystal += amount;
  progress.crystals = progress.miners.crystal;
}

function heroTrainingCostFor(level) {
  const next = level + 1;
  return { stone: 20 * next, copper: 10 * next, iron: next >= 3 ? 5 * (next - 2) : 0, crystal: next >= 5 ? next - 4 : 0 };
}

// ---- Pixel Arena prizes ---------------------------------------------------------------------------
// CLOSED unless ARENA_REWARDS_ENABLED is "true"; while closed, only the wallets in ARENA_TEST_WALLETS can
// win prizes. Everyone can still play for free without prizes. Game items only: never SAVO or KLV.
// The page never says "I won": it sends its moves, and the server replays the fight with its own seed.
// Each rival gives its prize once per wallet per UTC day.
// Pixel Arena rules. This block is IDENTICAL in worker.js and in assets/fighting/pixel-arena.html:
// the page plays the fight with it, and the server replays the same moves with the same seed.
const ARENA_HEROES = {
  Zarion: { hp: 180, d: [31, 39], sd: [90, 110] },
  Aquaria: { hp: 170, d: [17, 23], sd: [92, 104], heal: 6, sheal: 30 },
  Terrak: { hp: 240, d: [17, 23], sd: [84, 98], stun: 1 },
  Zephir: { hp: 155, d: [22, 28], sd: [20, 24], hits: [1, 0.6], multi: 4 },
  Solarius: { hp: 150, d: [17, 23], sd: [76, 88], burn: 5, sburn: 8 },
  Noctaris: { hp: 145, d: [26, 34], sd: [92, 108], crit: 0.3 }
};
const ARENA_RIVALS = [
  { name: "Gorrak", hp: 320, d: [21, 29], h: [52, 62] },
  { name: "Mordak", hp: 370, d: [28, 37], h: [64, 78] },
  { name: "Vorgath", hp: 450, d: [36, 46], h: [84, 100] },
  // venom: every hit you do not block adds a dose (up to 3) that hurts each turn; Defend cleans it.
  { name: "Sylvara", hp: 600, d: [34, 43], h: [80, 96], venom: 8 },
  // every: turns between big hits (4 for the others); pierce: share of the big hit that gets past Defend (0.25 for the others).
  { name: "Pyrax", hp: 760, d: [44, 55], h: [116, 136], every: 3, pierce: 0.35 }
];
// Hero Training Grounds: each level above 1 adds this much damage and health; rivals answer with a little more too.
const ARENA_TRAINING = { hero: 0.04, rival: 0.015, max: 10 };
// Adventure: 500 levels in 10 worlds of 50. Every 10th level is a boss.
// World 1 has the five arena rivals; from world 2 on there are ten, and Pyrax and Volkarn take turns closing the worlds.
// Numbers grow for both sides; the rivals grow a little faster, so later worlds ask for trained heroes.
const ARENA_LEVELS = 500, ARENA_WORLD = 50;
const ARENA_STAGE_BASE = [
  { hp: 339, d: [22, 31], h: [55, 66] },
  { hp: 327, d: [23, 32], h: [55, 66] },
  { hp: 331, d: [23, 31], h: [56, 67] },
  { hp: 323, d: [19, 24], h: [45, 53], venom: 5 },
  { hp: 350, d: [21, 27], h: [54, 64], every: 3, pierce: 0.35 },
  // From world 2 on. Quelzar: its heavy blow leaves 3 doses of venom. Vespera: heals with part of the damage it does.
  // Frostgar: its heavy blow takes energy away. Eidolor: normal attacks do half while it charges. Volkarn: hits harder below half health.
  { hp: 351, d: [23, 29], h: [52, 62], venom: 6, sting: true },
  { hp: 305, d: [21, 27], h: [51, 61], drain: 0.4 },
  { hp: 321, d: [21, 27], h: [51, 61], freeze: true },
  { hp: 325, d: [24, 31], h: [56, 67], fade: 0.5 },
  { hp: 332, d: [21, 27], h: [52, 62], rage: 1.25 }
];
// Training each level expects: Lv 2 at level 7, one more every 7 levels, Lv 10 from level 63 on.
const arenaStageTraining = level => Math.min(ARENA_TRAINING.max, 1 + level / 7);
// How strong the rivals are next to a hero with that training: about 1.13 is an even fight for a careful player.
const ARENA_STAGE_CURVE = [[1, 0.84], [5, 0.96], [10, 1.095], [15, 1.108], [25, 1.112], [60, 1.115], [100, 1.12], [200, 1.126], [350, 1.131], [500, 1.135]];
// A hero trained beyond what the level expects also meets tougher rivals: extra training helps, but does not win alone.
const ARENA_STAGE_EXTRA = 0.033;
// Rivals (rows) meet each hero (Zarion, Aquaria, Terrak, Zephir, Solarius, Noctaris) with the strength that makes the fight
// equally hard for all six, so no level is impossible for a hero. Measured by simulation.
const ARENA_STAGE_MATCH = [
  [0.996, 1.13, 1.235, 0.975, 0.974, 0.935],
  [1.017, 1.109, 1.261, 0.978, 0.958, 0.921],
  [1.007, 1.12, 1.259, 0.98, 0.958, 0.927],
  [1.029, 1.111, 1.208, 0.974, 0.965, 0.918],
  [1.005, 1.145, 1.16, 0.952, 1.106, 0.968],
  [0.999, 1.138, 1.197, 0.95, 1, 0.952],
  [0.996, 1.094, 1.172, 0.942, 1.071, 0.979],
  [0.955, 1.049, 1.307, 0.924, 1.071, 0.921],
  [1.022, 1.105, 1.266, 0.973, 0.96, 0.918],
  [1.001, 1.143, 1.26, 0.971, 0.954, 0.919]
];
function arenaStage(level) {
  const at = ARENA_STAGE_CURVE.findIndex(([n]) => level <= n), [n1, v1] = ARENA_STAGE_CURVE[at], [n0, v0] = ARENA_STAGE_CURVE[Math.max(0, at - 1)];
  const train = arenaStageTraining(level), hard = (n1 === n0 ? v1 : v0 + (v1 - v0) * (level - n0) / (n1 - n0)) * (1 + (train - 1) * ARENA_TRAINING.hero);
  const boss = level % 10 === 0, decade = Math.floor((level - 1) / 10);
  const many = level > ARENA_WORLD ? 10 : 5;
  const rival = boss ? decade % many : level < 10 ? [0, 1, 0, 2, 1, 3, 2, 4, 3][level - 1] : (level - 1 + decade) % many, base = ARENA_STAGE_BASE[rival];
  const power = 1 + (level - 1) * 0.004;
  const hp = power * hard * (boss ? 1.025 : 1), hit = power * hard * (boss ? 1.025 : 1);
  const up = ([lo, hi]) => [Math.round(lo * hit), Math.round(hi * hit)];
  return { ...base, level, rival, boss, power, train, hp: Math.round(base.hp * hp), d: up(base.d), h: up(base.h),
    ...(base.venom ? { venom: base.venom * hit } : {}) };
}
// stage: an Adventure level from arenaStage(); without it this is one of the five arena rivals.
function arenaFight(heroName, rival, seed, training = 1, stage = null) {
  const up = Math.max(1, Math.min(ARENA_TRAINING.max, training)) - 1, tough = stage ? ARENA_STAGE_MATCH[stage.rival][Object.keys(ARENA_HEROES).indexOf(heroName)] * (1 + Math.max(0, up + 1 - stage.train) * ARENA_STAGE_EXTRA) : 1 + up * ARENA_TRAINING.rival;
  const H = ARENA_HEROES[heroName], E = stage || ARENA_RIVALS[rival], power = (stage ? stage.power : 1 + rival * 0.2) * (1 + up * ARENA_TRAINING.hero);
  const max = Math.round(H.hp * (stage ? stage.power : 1 + rival * 0.25) * (1 + up * ARENA_TRAINING.hero));
  const s = { p: max, e: Math.round(E.hp * tough), max, power, fire: 0, turn: 0, burn: 0, venom: 0, charge: false, over: "" };
  let a = seed >>> 0;
  const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const roll = ([lo, hi]) => lo + Math.floor(rnd() * (hi - lo + 1));
  // move: "a" attack, "d" defend, "k" special (needs 3 energy). Returns what happened, or null if not allowed.
  s.step = move => {
    if (s.over || !["a", "d", "k"].includes(move) || (move === "k" && s.fire < 3)) return null;
    const ev = { hits: [], heal: 0, burn: 0, foe: "", foeDmg: 0, venom: 0, drain: 0, frozen: 0, faded: false, rage: false };
    s.turn++;
    const heal = n => { const got = Math.min(Math.round((n || 0) * power), s.max - s.p); s.p += got; ev.heal = got; };
    if (move === "d") s.fire = Math.min(3, s.fire + 1);
    else {
      const special = move === "k", parts = special ? Array(H.multi || 1).fill(1) : H.hits || [1];
      for (const part of parts) {
        if (s.e <= 0) break;
        const crit = !special && !!H.crit && rnd() < H.crit;
        const faded = !!E.fade && s.charge && !special;
        if (faded) ev.faded = true;
        const n = Math.round(roll(special ? H.sd : H.d) * part * (crit ? 2 : 1) * power * (faded ? E.fade : 1));
        s.e = Math.max(0, s.e - n);
        ev.hits.push({ n, crit });
      }
      heal(special ? H.sheal : H.heal);
      s.burn += Math.round(((special ? H.sburn : H.burn) || 0) * power);
      s.fire = special ? 0 : Math.min(3, s.fire + 1);
    }
    if (s.e <= 0) { s.over = "win"; return ev; }
    if (s.burn) { ev.burn = s.burn; s.e = Math.max(0, s.e - s.burn); if (s.e <= 0) { s.over = "win"; return ev; } }
    const guard = move === "d", every = E.every || 4;
    if (guard) s.venom = 0;
    if (s.venom) { ev.venom = Math.round(E.venom * s.venom * tough); s.p = Math.max(0, s.p - ev.venom); if (s.p <= 0) { s.over = "lose"; return ev; } }
    ev.rage = !!E.rage && s.e < Math.round(E.hp * tough) / 2;
    const foeRoll = range => Math.round(roll(range) * tough * (ev.rage ? E.rage : 1));
    if (move === "k" && H.stun) { s.charge = false; ev.foe = "stun"; }
    else if (s.charge) { s.charge = false; ev.foe = "heavy"; const n = foeRoll(E.h); ev.foeDmg = guard ? Math.round(n * (E.pierce || 0.25)) : n; }
    else if (s.turn % every === every - 1) { s.charge = true; ev.foe = "charge"; }
    else { ev.foe = "hit"; const n = foeRoll(E.d); ev.foeDmg = guard ? Math.round(n * 0.4) : n; }
    if (E.venom && ev.foeDmg && !guard && (!E.sting || ev.foe === "heavy")) s.venom = Math.min(3, s.venom + (E.sting ? 3 : 1));
    if (E.freeze && ev.foe === "heavy") { ev.frozen = guard ? Math.min(1, s.fire) : s.fire; s.fire -= ev.frozen; }
    if (E.drain && ev.foeDmg) { ev.drain = Math.min(Math.round(ev.foeDmg * E.drain), Math.round(E.hp * tough) - s.e); s.e += ev.drain; }
    s.p = Math.max(0, s.p - ev.foeDmg);
    if (s.p <= 0) s.over = "lose";
    return ev;
  };
  return s;
}
// End of the shared Pixel Arena rules.
const ARENA_REWARDS = [
  { xp: 20, crystals: 3, commonChests: 0 },
  { xp: 30, crystals: 5, commonChests: 0 },
  { xp: 50, crystals: 10, commonChests: 1 },
  { xp: 60, crystals: 12, commonChests: 1 },
  { xp: 80, crystals: 15, commonChests: 1 }
];
// Sylvara and Pyrax are open to everyone when ARENA_NEW_RIVALS_ENABLED is "true"; until then only for ARENA_TEST_WALLETS.
const ARENA_FIRST_RIVALS = 3;
function arenaRivalsFor(env, wallet) {
  const open = env.ARENA_NEW_RIVALS_ENABLED === "true" || arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, wallet);
  return open ? ARENA_RIVALS.length : ARENA_FIRST_RIVALS;
}
const ARENA_MIN_TURN_MS = 1500;               // the page needs longer than this to show one turn
const ARENA_MAX_FIGHT_MS = 60 * 60 * 1000;
function arenaOpenFor(env, wallet) {
  if (env.ARENA_REWARDS_ENABLED === "true") return true;
  const list = (typeof env.ARENA_TEST_WALLETS === "string" ? env.ARENA_TEST_WALLETS : "").split(",").map(w => w.trim());
  return !!wallet && !!decodeKleverAddress(wallet) && list.includes(wallet);
}
// Weekly ranking: the first win of the day against each rival gives 100 points per rival number, plus 1 to 100 for
// the health left. The first clear of each Adventure level gives 20, 100 (boss) or 300 (world boss). Weeks start on Monday (UTC). Points come only from fights the server replayed.
const ARENA_DAILY_WEEK_MAX = 7 * ARENA_RIVALS.reduce((n, _, i) => n + (i + 1) * 100 + 100, 0);
function arenaLevelPoints(level) { return level % ARENA_WORLD === 0 ? 300 : level % 10 === 0 ? 100 : 20; }
const ARENA_WEEK_MAX_POINTS = ARENA_DAILY_WEEK_MAX + Array.from({ length: ARENA_LEVELS }, (_, i) => arenaLevelPoints(i + 1)).reduce((a, b) => a + b, 0);
function arenaWeek(now) { const d = new Date(now); return utcDay(now - ((d.getUTCDay() + 6) % 7) * 86400000); }
function arenaRankingOpenFor(env, wallet) {
  return env.ARENA_RANKING_ENABLED === "true" || arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, wallet);
}
function arenaAddPoints(progress, points, now) {
  const a = progress.arena, week = arenaWeek(now);
  if (a.week !== week) { a.week = week; a.points = 0; }
  a.points = Math.min(ARENA_WEEK_MAX_POINTS, a.points + points); a.pointsAt = now;
  return points;
}
// ---- Adventure: 500 levels ---- Each level pays once, the first time it is cleared.
function arenaAdventureOpenFor(env, wallet) {
  return env.ARENA_ADVENTURE_ENABLED === "true" || arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, wallet);
}
function arenaLevelPrize(level) {
  if (level === ARENA_LEVELS) return { xp: 300, crystals: 100, commonChests: 5 };
  if (level % ARENA_WORLD === 0) return { xp: 60, crystals: 15, commonChests: 1 };
  if (level % 10 === 0) return { xp: 25, crystals: 5, commonChests: 0 };
  return { xp: 5, crystals: 1, commonChests: 0 };
}
function sanitizeAdventure(raw) {
  const r = raw && typeof raw === "object" ? raw : {}, f = r.fight;
  const ok = f && typeof f === "object" && Object.prototype.hasOwnProperty.call(ARENA_HEROES, f.hero) && Number.isInteger(f.level) && f.level >= 1 && f.level <= ARENA_LEVELS &&
    Number.isInteger(f.seed) && f.seed >= 0 && f.seed <= 0xffffffff && Number.isSafeInteger(f.startedAt);
  return { cleared: progressInt(r.cleared, ARENA_LEVELS), fight: ok ? { hero: f.hero, level: f.level, seed: f.seed, startedAt: f.startedAt,
    training: Math.max(1, Math.min(ARENA_TRAINING.max, progressInt(f.training, ARENA_TRAINING.max))) } : null };
}
function sanitizeArena(raw) {
  const r = raw && typeof raw === "object" ? raw : {}, f = r.fight;
  const ok = f && typeof f === "object" && Object.prototype.hasOwnProperty.call(ARENA_HEROES, f.hero) &&
    Number.isInteger(f.rival) && f.rival >= 0 && f.rival < ARENA_RIVALS.length &&
    Number.isInteger(f.seed) && f.seed >= 0 && f.seed <= 0xffffffff && Number.isSafeInteger(f.startedAt);
  return {
    day: typeof r.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.day) ? r.day : "",
    done: progressInt(r.done, (1 << ARENA_RIVALS.length) - 1),
    run: progressInt(r.run, ARENA_RIVALS.length),
    cup: sanitizeCup(r.cup),
    supporter: Object.fromEntries(["common", "rare", "epic"].map(k => [k, progressInt(r.supporter && r.supporter[k], 1000000)])),   // supporter chests already taken
    adventure: sanitizeAdventure(r.adventure),
    week: typeof r.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.week) ? r.week : "",
    points: progressInt(r.points, ARENA_WEEK_MAX_POINTS), pointsAt: progressInt(r.pointsAt, Number.MAX_SAFE_INTEGER),
    fight: ok ? { hero: f.hero, rival: f.rival, seed: f.seed, startedAt: f.startedAt,
      training: Math.max(1, Math.min(ARENA_TRAINING.max, progressInt(f.training, ARENA_TRAINING.max))) } : null
  };
}
// ---- KLV Cup (weekly tournament) ----
// Everyone plays the same hero of the day at level 1, so nothing bought, trained or picked helps. As many runs as they want, and only the best run of each day counts: against every rival in order,
// and the run ends with the first defeat. The server plays every turn: the page never learns the seed, so reloading
// cannot undo a lost fight. This code never moves KLV: the owner reviews the winners and pays by hand.
const CUP_WEEK_MAX = ARENA_DAILY_WEEK_MAX, CUP_MIN_DAYS = 5, CUP_MIN_LEVEL = 3;
// Signs of a robot, only for the owner's review (they never block or punish by themselves): runs in one day, different hours
// played in one day, and the share of turns answered almost as fast as the screen allows (the page needs about 1.8 s per turn).
const CUP_SIGNS = { runs: 150, hours: 16, quickMs: 2000, quickShare: 0.9, quickTurns: 200 };
const CUP_DAY = /^\d{4}-\d{2}-\d{2}$/;
const cupHero = day => { const all = Object.keys(ARENA_HEROES); return all[Math.floor(Date.parse(day + "T00:00:00Z") / 86400000) % all.length]; };
// How tough each rival (rows) is against each hero (Zarion, Aquaria, Terrak, Zephir, Solarius, Noctaris): an easy start and a hard
// end for every hero. Measured by simulation: a very good player beats the first rival almost always and the last about half the time.
const CUP_HARD = [
  [1.141, 1.3, 1.365, 1.124, 1.081, 1.051],
  [1.18, 1.24, 1.414, 1.085, 1.103, 1.029],
  [1.139, 1.208, 1.358, 1.023, 1.09, 0.993],
  [1.038, 1.193, 1.244, 0.987, 1.081, 0.948],
  [1.081, 1.154, 1.167, 0.926, 1.038, 0.931]
];
function cupStage(hero, rival) {
  const b = ARENA_RIVALS[rival], at = Object.keys(ARENA_HEROES).indexOf(hero), k = CUP_HARD[rival][at] / ARENA_STAGE_MATCH[rival][at];
  const up = r => r.map(n => Math.round(n * k * 10) / 10);
  return { ...b, rival, power: 1 + rival * 0.2, train: ARENA_TRAINING.max, hp: b.hp * k, d: up(b.d), h: up(b.h), ...(b.venom ? { venom: b.venom * k } : {}) };
}
const cupAdmins = env => (typeof env.ARENA_CUP_ADMIN_WALLETS === "string" ? env.ARENA_CUP_ADMIN_WALLETS : String(env.ARENA_TEST_WALLETS || "")).split(",").map(w => w.trim()).filter(Boolean);
function arenaCupOpenFor(env, wallet) {
  return env.ARENA_CUP_ENABLED === "true" || arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, wallet);
}
// The weekly prize: a guaranteed base plus a share of the delivered shop sales of the week BEFORE, with no limit (whole KLV).
// So the prize is known and fixed before the week starts, and this week's sales raise next week's prize.
// ARENA_CUP_POOL = "10000,20" (base, percent) makes it real; without it the page says it is only an example.
const CUP_SPLIT = [30, 20, 14, 10, 8, 3.6, 3.6, 3.6, 3.6, 3.6];   // percent of the prize for places 1 to 10
function cupPoolRules(env) {
  const v = (typeof env.ARENA_CUP_POOL === "string" ? env.ARENA_CUP_POOL : "").split(",").map(Number);
  const set = v.length === 2 && v.every(n => Number.isSafeInteger(n) && n >= 0) && v[0] > 0 && v[1] <= 100;
  return { base: set ? v[0] : 10000, percent: set ? v[1] : 20, example: !set };
}
const cupPrevWeek = week => utcDay(Date.parse(week + "T00:00:00Z") - 7 * 86400000);
async function cupPool(env, week) {
  const rules = cupPoolRules(env), from = cupPrevWeek(week);
  let units = 0;
  try {
    const row = await env.DB.prepare("SELECT COALESCE(SUM(CAST(price_units AS INTEGER)), 0) AS units FROM shop_orders WHERE status = 'delivered' AND delivered_at >= ? AND delivered_at < ?")
      .bind(from + " 00:00:00", week + " 00:00:00").first();
    units = Number(row && row.units) || 0;
  } catch (error) { if (!/no such table/i.test(String(error && error.message))) throw error; }
  const total = rules.base + Math.floor(units / 1000000 * rules.percent / 100);
  return { example: rules.example, pool: { total, base: rules.base, percent: rules.percent }, prizes: CUP_SPLIT.map(p => Math.floor(total * p / 1000 + 1e-9) * 10) };
}
// ---- Prize Supporters: thanks for shop purchases. A badge, a list and game chests; never cup points and never KLV. ----
const SUPPORT_FROM = "2026-12-28 00:00:00";                                   // purchases from the first open cup on
const SUPPORT_CHESTS = [["epic", 1000], ["rare", 400], ["common", 150]];      // one chest per purchase of at least this many KLV
function supportersOpenFor(env, wallet) {
  return env.SUPPORTERS_ENABLED === "true" || arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, wallet);
}
async function shopRows(env, sql, ...args) {
  try { return (await env.DB.prepare(sql).bind(...args).all()).results || []; }
  catch (error) { if (/no such table/i.test(String(error && error.message))) return []; throw error; }
}
// This week's buyers, by how much of next week's prize comes from their purchases.
async function cupSupporters(env, week) {
  const end = utcDay(Date.parse(week + "T00:00:00Z") + 7 * 86400000), { percent } = cupPoolRules(env), team = cupAdmins(env);
  const rows = await shopRows(env, "SELECT wallet, SUM(CAST(price_units AS INTEGER)) AS units, MIN(delivered_at) AS at FROM shop_orders WHERE status = 'delivered' AND delivered_at >= ? AND delivered_at < ? " +
    "GROUP BY wallet ORDER BY units DESC, at ASC, wallet ASC LIMIT 1000", week + " 00:00:00", end + " 00:00:00");
  const list = rows.map(r => ({ wallet: r.wallet, added: Math.floor(Number(r.units) / 1000000 * percent / 100), team: team.includes(r.wallet) }));
  const first = list.find(x => !x.team);
  if (first) first.top = true;
  return list;
}
async function supporterChests(env, wallet, got) {
  const left = { common: 0, rare: 0, epic: 0 };
  for (const r of await shopRows(env, "SELECT CAST(price_units AS INTEGER) AS units FROM shop_orders WHERE wallet = ? AND status = 'delivered' AND delivered_at >= ?", wallet, SUPPORT_FROM)) {
    const chest = SUPPORT_CHESTS.find(([, klv]) => Number(r.units) >= klv * 1000000);
    if (chest) left[chest[0]] += 1;
  }
  for (const k of Object.keys(left)) left[k] = Math.max(0, left[k] - got[k]);
  return left;
}
function sanitizeCupWeek(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return { week: typeof r.week === "string" && CUP_DAY.test(r.week) ? r.week : "", points: progressInt(r.points, CUP_WEEK_MAX),
    days: progressInt(r.days, 7), at: progressInt(r.at, Number.MAX_SAFE_INTEGER),
    runs: progressInt(r.runs, 1000000), dayRuns: progressInt(r.dayRuns, 100000), dayHours: progressInt(r.dayHours, 24), turns: progressInt(r.turns, 10000000), quick: progressInt(r.quick, 10000000) };
}
function sanitizeCup(raw) {
  const r = raw && typeof raw === "object" ? raw : {}, run = r.run;
  const ok = run && typeof run === "object" && CUP_DAY.test(run.day) && Object.prototype.hasOwnProperty.call(ARENA_HEROES, run.hero) &&
    Number.isInteger(run.rival) && run.rival >= 0 && run.rival < ARENA_RIVALS.length && typeof run.moves === "string" && /^[adk]{0,200}$/.test(run.moves);
  return { ...sanitizeCupWeek(r), prev: r.prev ? sanitizeCupWeek(r.prev) : null,
    run: ok ? { day: run.day, hero: run.hero, rival: run.rival, moves: run.moves, startedAt: progressInt(run.startedAt, Number.MAX_SAFE_INTEGER),
      points: progressInt(run.points, CUP_WEEK_MAX), gained: progressInt(run.gained, 1000),
      // n: which run of the day; best: the best run of the day so far, already inside the week points (older saves had one run)
      n: Math.max(1, progressInt(run.n, 100000)), hours: progressInt(run.hours, 0xffffff), last: progressInt(run.last, Number.MAX_SAFE_INTEGER), best: run.best === undefined ? progressInt(run.points, CUP_WEEK_MAX) : progressInt(run.best, CUP_WEEK_MAX), over: ["win", "lose"].includes(run.over) ? run.over : "" } : null };
}
async function cupSeed(env, wallet, run) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.PLAYER_SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(["arena-cup", wallet, run.day, run.hero, run.rival, ...(run.n > 1 ? [run.n] : [])].join("|")));
  return new DataView(mac).getUint32(0);
}
async function cupReplay(env, wallet, run) {
  const fight = arenaFight(run.hero, run.rival, await cupSeed(env, wallet, run), 1, cupStage(run.hero, run.rival)), foeMax = fight.e;
  let ev = null;
  for (const move of run.moves) ev = fight.step(move);
  return { fight, foeMax, ev };
}
const cupRunOver = run => run.over === "lose" || (run.over === "win" && run.rival === ARENA_RIVALS.length - 1);
function cupView(cup, { fight, foeMax, ev }) {
  const run = cup.run, { p, e, max, power, fire, turn, venom, charge, over } = fight;
  return { hero: run.hero, rival: run.rival, rivals: ARENA_RIVALS.length, turn: run.moves.length, ev, fight: { p, e, max, foeMax, power, fire, turn, venom, charge, over },
    over: run.over, runOver: cupRunOver(run), gained: run.gained, runPoints: run.points, weekPoints: cup.points,
    run: run.n, dayBest: run.best };
}
function cupWeek(cup, now) {
  const week = arenaWeek(now);
  if (cup.week === week) return;
  if (cup.week) cup.prev = sanitizeCupWeek(cup);
  Object.assign(cup, sanitizeCupWeek({ week }));
}
// Hero Training Grounds levels count in the arena when ARENA_TRAINING_ENABLED is "true"; until then only for
// ARENA_TEST_WALLETS. The level always comes from the saved progress, never from the page.
function arenaTrainingFor(env, wallet, progress, hero) {
  const open = env.ARENA_TRAINING_ENABLED === "true" || arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, wallet);
  return open ? Math.max(1, Math.min(ARENA_TRAINING.max, progress.heroLevels[hero] || 1)) : 1;
}
function arenaToday(progress, now) {
  const day = utcDay(now);
  if (progress.arena.day !== day) { progress.arena.day = day; progress.arena.done = 0; }
}

const ACTIONS = {
  "arena/start": (progress, body, now, env, wallet) => {
    if (!arenaOpenFor(env, wallet)) return { error: "Pixel Arena prizes are not open yet.", status: 403 };
    const hero = body && body.hero, rival = body && body.rival;
    if (typeof hero !== "string" || !Object.prototype.hasOwnProperty.call(ARENA_HEROES, hero)) return { error: "Unknown hero.", status: 400 };
    if (!Number.isInteger(rival) || rival < 0 || rival >= ARENA_RIVALS.length) return { error: "Unknown rival.", status: 400 };
    if (rival >= arenaRivalsFor(env, wallet)) return { error: "This rival is not open yet.", status: 403 };
    // Rivals come in order: each one opens after beating the one before it in this run.
    if (rival > progress.arena.run) return { error: "Beat the previous rival first.", status: 409 };
    arenaToday(progress, now);
    progress.arena.run = rival;
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    // A page from before training does not send "training": it plays, and is replayed, at level 1.
    const training = body.training === true ? arenaTrainingFor(env, wallet, progress, hero) : 1;
    progress.arena.fight = { hero, rival, seed, startedAt: now, training };
    return { result: { seed, hero, rival, training, rivals: arenaRivalsFor(env, wallet), prize: progress.arena.done & (1 << rival) ? null : ARENA_REWARDS[rival] } };
  },
  "arena/adventure-start": (progress, body, now, env, wallet) => {
    if (!arenaAdventureOpenFor(env, wallet)) return { error: "Adventure is not open yet.", status: 403 };
    const adventure = progress.arena.adventure, hero = body && body.hero, level = body && body.level;
    if (typeof hero !== "string" || !Object.prototype.hasOwnProperty.call(ARENA_HEROES, hero)) return { error: "Unknown hero.", status: 400 };
    if (!Number.isInteger(level) || level < 1 || level > ARENA_LEVELS) return { error: "Unknown level.", status: 400 };
    if (level > adventure.cleared + 1) return { error: "Clear the previous level first.", status: 409 };
    const seed = crypto.getRandomValues(new Uint32Array(1))[0], training = arenaTrainingFor(env, wallet, progress, hero);
    adventure.fight = { hero, level, seed, startedAt: now, training };
    return { result: { seed, hero, level, training, cleared: adventure.cleared, prize: level > adventure.cleared ? arenaLevelPrize(level) : null } };
  },
  "arena/adventure-finish": (progress, body, now, env, wallet) => {
    if (!arenaAdventureOpenFor(env, wallet)) return { error: "Adventure is not open yet.", status: 403 };
    const adventure = progress.arena.adventure, fight = adventure.fight, moves = body && body.moves;
    if (!fight) return { error: "No level in progress.", status: 409 };
    if (typeof moves !== "string" || !/^[adk]{1,200}$/.test(moves)) return { error: "Invalid moves.", status: 400 };
    const age = now - fight.startedAt;
    if (age < 0 || age > ARENA_MAX_FIGHT_MS) return { error: "That fight has expired.", status: 409 };
    if (age < moves.length * ARENA_MIN_TURN_MS) return { error: "That fight was too short to count.", status: 409 };
    const stage = arenaStage(fight.level), replay = arenaFight(fight.hero, stage.rival, fight.seed, fight.training, stage);
    for (const move of moves) if (!replay.step(move)) return { error: "Those moves are not possible.", status: 409 };
    if (replay.over !== "win") return { error: "That fight was not won.", status: 409 };
    adventure.fight = null;
    if (fight.level <= adventure.cleared) return { result: { win: true, prize: null, cleared: adventure.cleared } };
    if (fight.level !== adventure.cleared + 1) return { error: "Clear the previous level first.", status: 409 };
    adventure.cleared = fight.level;
    const prize = arenaLevelPrize(fight.level);
    progress.xp += prize.xp;
    while (progress.xp >= 100) { progress.xp -= 100; progress.level += 1; }
    addCrystalsTo(progress, prize.crystals);
    progress.chests.common += prize.commonChests;
    const points = arenaAddPoints(progress, arenaLevelPoints(fight.level), now);
    return { result: { win: true, prize, cleared: adventure.cleared, ...(arenaRankingOpenFor(env, wallet) ? { points, weekPoints: progress.arena.points } : {}) } };
  },
  // Starts today's run, opens the next rival after a win, or continues the fight in progress after a reload.
  "arena/cup-start": async (progress, body, now, env, wallet) => {
    if (!arenaCupOpenFor(env, wallet)) return { error: "The KLV Cup is not open yet.", status: 403 };
    const cup = progress.arena.cup, today = utcDay(now);
    cupWeek(cup, now);
    if (cup.run && cup.run.day === today) {
      const run = cup.run;
      if (cupRunOver(run)) {
        cup.runs += 1;
        Object.assign(run, { n: run.n + 1, rival: 0, moves: "", startedAt: now, points: 0, gained: 0, over: "" });
      } else if (run.over === "win") Object.assign(run, { rival: run.rival + 1, moves: "", startedAt: now, gained: 0, over: "" });
    } else {
      cup.run = { day: today, hero: cupHero(today), rival: 0, moves: "", startedAt: now, points: 0, gained: 0, n: 1, best: 0, hours: 0, last: 0, over: "" };
      cup.runs += 1; cup.days = Math.min(7, cup.days + 1);
    }
    return { result: cupView(cup, await cupReplay(env, wallet, cup.run)) };
  },
  // One turn. "turn" is how many turns the page has seen, so a repeated request never plays twice.
  "arena/cup-move": async (progress, body, now, env, wallet) => {
    if (!arenaCupOpenFor(env, wallet)) return { error: "The KLV Cup is not open yet.", status: 403 };
    const cup = progress.arena.cup, run = cup.run, move = body && body.move, turn = body && body.turn;
    if (!run || run.day !== utcDay(now)) return { error: "This run has ended. Start today's run.", status: 409 };
    if (!["a", "d", "k"].includes(move) || !Number.isInteger(turn)) return { error: "Invalid move.", status: 400 };
    if (turn === run.moves.length - 1 && run.moves[turn] === move) return { result: cupView(cup, await cupReplay(env, wallet, run)) };
    if (run.over || turn !== run.moves.length || turn >= 200) return { error: "That turn was already played.", status: 409 };
    if (now - run.startedAt < turn * ARENA_MIN_TURN_MS) return { error: "Too fast. Wait a moment.", status: 429 };
    const before = (await cupReplay(env, wallet, run)).fight;
    if (!before.step(move)) return { error: "That move is not possible.", status: 409 };
    run.moves += move;
    // counted for the review: pace, hours of the day and runs
    cup.turns += 1; if (turn && now - run.last < CUP_SIGNS.quickMs) cup.quick += 1;
    run.last = now; run.hours |= 1 << new Date(now).getUTCHours();
    cup.dayRuns = Math.max(cup.dayRuns, run.n); cup.dayHours = Math.max(cup.dayHours, run.hours.toString(2).replace(/0/g, "").length);
    if (before.over) {
      run.over = before.over;
      if (before.over === "win") {
        run.gained = (run.rival + 1) * 100 + Math.max(1, Math.round(100 * before.p / before.max));
        run.points += run.gained;
        cupWeek(cup, now);
        if (run.points > run.best) { cup.points = Math.min(CUP_WEEK_MAX, cup.points + run.points - run.best); run.best = run.points; cup.at = now; }   // only what beats today's best run
      }
    }
    return { result: cupView(cup, await cupReplay(env, wallet, run)) };
  },
  "arena/finish": (progress, body, now, env, wallet) => {
    if (!arenaOpenFor(env, wallet)) return { error: "Pixel Arena prizes are not open yet.", status: 403 };
    const fight = progress.arena.fight, moves = body && body.moves;
    if (!fight) return { error: "No arena fight in progress.", status: 409 };
    if (typeof moves !== "string" || !/^[adk]{1,200}$/.test(moves)) return { error: "Invalid moves.", status: 400 };
    const age = now - fight.startedAt;
    if (age < 0 || age > ARENA_MAX_FIGHT_MS) return { error: "That fight has expired.", status: 409 };
    if (age < moves.length * ARENA_MIN_TURN_MS) return { error: "That fight was too short to count.", status: 409 };
    const replay = arenaFight(fight.hero, fight.rival, fight.seed, fight.training);
    for (const move of moves) if (!replay.step(move)) return { error: "Those moves are not possible.", status: 409 };
    if (replay.over !== "win") return { error: "That fight was not won.", status: 409 };
    progress.arena.fight = null;
    progress.arena.run = fight.rival + 1;
    arenaToday(progress, now);
    const bit = 1 << fight.rival;
    if (progress.arena.done & bit) return { result: { win: true, prize: null, alreadyToday: true } };
    progress.arena.done |= bit;
    const prize = ARENA_REWARDS[fight.rival];
    progress.xp += prize.xp;
    while (progress.xp >= 100) { progress.xp -= 100; progress.level += 1; }
    addCrystalsTo(progress, prize.crystals);
    progress.chests.common += prize.commonChests;
    const points = arenaAddPoints(progress, (fight.rival + 1) * 100 + Math.max(1, Math.round(100 * replay.p / replay.max)), now);
    return { result: { win: true, prize, ...(arenaRankingOpenFor(env, wallet) ? { points, weekPoints: progress.arena.points } : {}) } };
  },
  // Gives every supporter chest not taken yet. What was bought is read from the shop orders, never from the page.
  "shop/supporter-chests": async (progress, body, now, env, wallet) => {
    if (!supportersOpenFor(env, wallet)) return { error: "Prize Supporters is not open yet.", status: 403 };
    const got = progress.arena.supporter, left = await supporterChests(env, wallet, got);
    if (!(left.common + left.rare + left.epic)) return { error: "You have no supporter chests to take.", status: 409 };
    for (const k of Object.keys(left)) { got[k] += left[k]; progress.chests[k] += left[k]; }
    return { result: { chests: left } };
  },
  "chest/open": (progress, body) => {
    const type = body && body.type;
    if (!Object.prototype.hasOwnProperty.call(CHEST_TABLE, type)) return { error: "Unknown chest.", status: 400 };
    if (progress.chests[type] <= 0) return { error: "You do not have this chest.", status: 409 };
    progress.chests[type] -= 1;
    // A starter chest is opened first, and its crystals stay starter items (not tradeable).
    const starter = progress.locked.chests[type] > 0;
    if (starter) progress.locked.chests[type] -= 1;
    const drops = {};
    for (const [key, min, max, chance] of CHEST_TABLE[type]) {
      if (chance < 1 && randomFloat() >= chance) continue;
      const amount = randomIntBetween(min, max);
      drops[key] = amount;
      if (key === "crystals") { addCrystalsTo(progress, amount); if (starter) progress.locked.crystal += amount; }
      else progress[key] += amount;
    }
    return { result: { type, drops, starter } };
  },
  "battle/start": (progress, body, now) => {
    const age = now - progress.battleStartedAt;
    if (!progress.battleStartedAt || age < 0 || age > MAX_BATTLE_AGE_MS) progress.battleStartedAt = now;
    return { result: {} };
  },
  "battle/win": (progress, body, now, env) => {
    const age = now - progress.battleStartedAt;
    if (!progress.battleStartedAt) return { error: "No battle in progress.", status: 409 };
    if (age < MIN_BATTLE_MS) return { error: "That battle was too short to count.", status: 409 };
    progress.battleStartedAt = 0;
    progress.wins += 1;
    // Rewarded wins per UTC day are limited (bots can win a battle every 5 seconds all day).
    const today = utcDay(now);
    if (progress.battleDaily.day !== today) progress.battleDaily = { day: today, rewarded: 0 };
    const limit = battleRewardLimit(env);
    if (progress.battleDaily.rewarded >= limit) {
      return { result: { xp: 0, crystals: 0, commonChests: 0, dailyLimitReached: true, rewardedToday: progress.battleDaily.rewarded, limit } };
    }
    progress.battleDaily.rewarded += 1;

    progress.xp += 30;
    while (progress.xp >= 100) { progress.xp -= 100; progress.level += 1; }
    addCrystalsTo(progress, 5);
    progress.chests.common += 1;
    const risk = progress.battleDaily.rewarded === limit ? { kind: "battle_reward_limit", detail: "limit " + limit } : null;
    return { result: { xp: 30, crystals: 5, commonChests: 1, rewardedToday: progress.battleDaily.rewarded, limit }, risk };
  },
  "hero/upgrade": (progress, body) => {
    const hero = body && body.hero;
    if (!PROGRESS_HEROES.includes(hero)) return { error: "Unknown hero.", status: 400 };
    const level = progress.heroLevels[hero];
    if (level >= 10) return { error: "Maximum hero level reached.", status: 409 };
    const cost = heroTrainingCostFor(level);
    if (!Object.keys(cost).every(k => progress.miners[k] >= cost[k])) return { error: "Not enough materials.", status: 409 };
    spendMaterials(progress, cost);
    progress.heroLevels[hero] = level + 1;
    return { result: { hero, level: level + 1 } };
  },
  "forge/upgrade": (progress) => {
    const target = progress.miners.pickaxe + 1;
    if (target > 4) return { error: "Your pickaxe is already at maximum level.", status: 409 };
    const cost = { ...PICKAXE_UPGRADE_COST[target], crystal: target === 4 ? 8 : 0 };
    if (!Object.keys(cost).every(k => progress.miners[k] >= cost[k])) return { error: "Not enough materials.", status: 409 };
    spendMaterials(progress, cost);
    progress.miners.pickaxe = target;
    return { result: { pickaxe: target } };
  }
};

async function handlePlayerAction(request, env, action) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);
  const wallet = session.walletAddress;

  const limit = await checkChatRateLimit(env.DB, request, "action", 60);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);

  let body = {};
  const text = await request.text();
  if (text.length > 1024) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }

  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      "SELECT progress_json, version FROM player_progress WHERE wallet_address = ?"
    ).bind(wallet).first();
    let progress = null;
    try { progress = row ? sanitizeProgress(JSON.parse(row.progress_json)) : null; } catch {}
    if (!progress) return json(request, { ok: false, error: "Sync your progress first." }, 409);

    const outcome = await ACTIONS[action](progress, body, Date.now(), env, wallet);
    if (outcome.error) return json(request, { ok: false, error: outcome.error }, outcome.status || 400);

    const result = await env.DB.prepare(
      "UPDATE player_progress SET progress_json = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE wallet_address = ? AND version = ?"
    ).bind(JSON.stringify(progress), wallet, row.version).run();
    if (result && result.meta && result.meta.changes === 1) {
      if (outcome.risk) await logRisk(env, request, wallet, outcome.risk.kind, outcome.risk.detail);
      return json(request, { ok: true, result: outcome.result, version: row.version + 1, progress });
    }
  }
  return json(request, { ok: false, error: "Version conflict. Try again." }, 409);
}

// ---- Anti-abuse log ----------------------------------------------------------------------------
// Signals for the owner to review (bots, multi-wallet farms): limits reached, refused market moves,
// lopsided trades, new wallets per network. Best effort: it never blocks or breaks a player action,
// and does nothing until migration 0007 creates the table. Only a hash of the IP is kept.
async function logRisk(env, request, wallet, kind, detail) {
  try {
    const ip = request && request.headers ? await hashClientIp(request.headers.get("CF-Connecting-IP")) : null;
    await env.DB.prepare("INSERT INTO risk_events (wallet, kind, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(wallet || null, kind, String(detail || "").slice(0, 200), ip, nowSeconds()).run();
  } catch {}
}

// ---- Market eligibility --------------------------------------------------------------------------
// Offering, buying or reserving on any market needs MARKET_MIN_MINE_DAYS (default 3) verified
// mining days, counted by the server. A wallet made a minute ago cannot be used to move items.
function marketMinDays(env) { return cycleInt(env, "MARKET_MIN_MINE_DAYS", 3, 0, 365); }
function marketEligible(progress, env) { return progress.marketGrandfathered || progress.miningStats.days >= marketMinDays(env); }
function notEligibleError(request, env) {
  return json(request, { ok: false, notEligible: true, error: "Trading opens after " + marketMinDays(env) + " days of verified mining." }, 403);
}
// Reference values used ONLY to flag lopsided trades for review (never to block a trade).
const MARKET_REF_VALUE = { stone: 1, copper: 2, iron: 4, crystal: 8 };
function tradeRatio(offer) {
  const give = MARKET_REF_VALUE[offer.give_item] * offer.give_amount;
  const want = MARKET_REF_VALUE[offer.want_item] * offer.want_amount;
  return Math.max(give, want) / Math.max(1, Math.min(give, want));
}

// ---- Shared Trade Hall ----------------------------------------------------------------------
const MARKET_ITEMS = ["stone", "copper", "iron", "crystal"];
const MARKET_MAX_AMOUNT = 1000000;
const MARKET_MAX_OPEN_PER_WALLET = 10;
const MARKET_FEE_RATE = 0.05;

// 5% of the crystals in a trade (at least 1) is removed from the crystals the receiver gets.
// Trades of material for material have no fee.
function marketFee(offer) {
  const crystals = offer.give_item === "crystal" ? offer.give_amount : offer.want_item === "crystal" ? offer.want_amount : 0;
  return crystals > 0 ? Math.max(1, Math.ceil(crystals * MARKET_FEE_RATE)) : 0;
}
function addItem(progress, item, amount) {
  if (item === "crystal") addCrystalsTo(progress, amount);
  else progress.miners[item] += amount;
}
function itemCount(progress, item) {
  return item === "crystal" ? progress.miners.crystal : progress.miners[item];
}
function publicOffer(row, viewer) {
  return {
    id: row.id,
    seller_tag: walletTag(row.seller_wallet),
    mine: !!viewer && row.seller_wallet === viewer,
    give_item: row.give_item,
    give_amount: row.give_amount,
    want_item: row.want_item,
    want_amount: row.want_amount,
    fee: marketFee(row),
    created_at: row.created_at
  };
}
function guardStatement(db, conditionSql, ...params) {
  return db.prepare("INSERT INTO market_guard (ok) SELECT CASE WHEN " + conditionSql + " THEN 1 ELSE 0 END").bind(...params);
}
// Runs the statements as one transaction. Returns false when a guard failed (nothing applied).
async function runGuardedBatch(db, statements) {
  try {
    const results = await db.batch([...statements, db.prepare("DELETE FROM market_guard")]);
    return results;
  } catch (error) {
    if (/CHECK constraint failed/i.test(String(error && (error.message || error)))) return false;
    throw error;
  }
}
async function readProgressRow(db, wallet) {
  const row = await db.prepare("SELECT progress_json, version FROM player_progress WHERE wallet_address = ?").bind(wallet).first();
  if (!row) return null;
  let progress = null;
  try { progress = sanitizeProgress(JSON.parse(row.progress_json)); } catch {}
  return progress ? { progress, version: row.version } : null;
}
function updateProgressStatement(db, wallet, progress) {
  return db.prepare(
    "UPDATE player_progress SET progress_json = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE wallet_address = ?"
  ).bind(JSON.stringify(progress), wallet);
}
function marketInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MARKET_MAX_AMOUNT ? n : null;
}

async function handleMarketList(request, env) {
  const session = await verifyPlayerSession(request, env);
  const viewer = session ? session.walletAddress : null;
  const result = await env.DB.prepare(
    "SELECT id, seller_wallet, give_item, give_amount, want_item, want_amount, created_at FROM market_offers WHERE status = 'open' ORDER BY id DESC LIMIT 100"
  ).all();
  return json(request, { ok: true, offers: (result.results || []).map(row => publicOffer(row, viewer)) });
}

async function handleMarketAction(request, env, action) {
  if (!env.PLAYER_SESSION_SECRET) return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "Sign in with Klever Wallet to trade." }, 401);
  const wallet = session.walletAddress;
  const limit = await checkChatRateLimit(env.DB, request, "action", 60);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);

  let body = {};
  const text = await request.text();
  if (text.length > 1024) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
  const db = env.DB;

  for (let attempt = 0; attempt < 3; attempt++) {
    const mine = await readProgressRow(db, wallet);
    if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);

    if (action === "create") {
      const giveItem = body.giveItem, wantItem = body.wantItem;
      const giveAmount = marketInt(body.giveAmount), wantAmount = marketInt(body.wantAmount);
      if (!MARKET_ITEMS.includes(giveItem) || !MARKET_ITEMS.includes(wantItem) || giveItem === wantItem) {
        return json(request, { ok: false, error: "Choose two different items." }, 400);
      }
      if (!giveAmount || !wantAmount) return json(request, { ok: false, error: "Amounts must be whole numbers from 1 to 1,000,000." }, 400);
      if (!marketEligible(mine.progress, env)) { await logRisk(env, request, wallet, "market_not_eligible", "create"); return notEligibleError(request, env); }
      if (itemCount(mine.progress, giveItem) < giveAmount) return json(request, { ok: false, error: "You do not have enough " + giveItem + "." }, 409);
      if (tradeableCount(mine.progress, giveItem) < giveAmount) {
        await logRisk(env, request, wallet, "starter_items_blocked", "market create " + giveAmount + " " + giveItem);
        return json(request, { ok: false, starterLocked: true, error: "Starter items cannot be traded. You can offer up to " + tradeableCount(mine.progress, giveItem) + " " + giveItem + "." }, 409);
      }
      const progress = mine.progress;
      addItem(progress, giveItem, -giveAmount);
      const results = await runGuardedBatch(db, [
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
        guardStatement(db, "(SELECT COUNT(*) FROM market_offers WHERE seller_wallet = ? AND status = 'open') < ?", wallet, MARKET_MAX_OPEN_PER_WALLET),
        db.prepare("INSERT INTO market_offers (seller_wallet, give_item, give_amount, want_item, want_amount) VALUES (?, ?, ?, ?, ?)")
          .bind(wallet, giveItem, giveAmount, wantItem, wantAmount),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (!results) {
        const open = await db.prepare("SELECT COUNT(*) AS n FROM market_offers WHERE seller_wallet = ? AND status = 'open'").bind(wallet).first();
        if (open && open.n >= MARKET_MAX_OPEN_PER_WALLET) return json(request, { ok: false, error: "You can have up to 10 open offers." }, 409);
        continue;
      }
      const offerId = Number(results[2].meta && results[2].meta.last_row_id);
      return json(request, { ok: true, result: { offerId }, version: mine.version + 1, progress });
    }

    const offerId = Number(body.offerId);
    if (!Number.isInteger(offerId) || offerId < 1) return json(request, { ok: false, error: "Unknown offer." }, 400);
    const offer = await db.prepare("SELECT * FROM market_offers WHERE id = ?").bind(offerId).first();
    if (!offer || offer.status !== "open") return json(request, { ok: false, error: "This offer is no longer available." }, 409);

    if (action === "cancel") {
      if (offer.seller_wallet !== wallet) return json(request, { ok: false, error: "Only the seller can cancel this offer." }, 403);
      const progress = mine.progress;
      addItem(progress, offer.give_item, offer.give_amount);
      const results = await runGuardedBatch(db, [
        guardStatement(db, "EXISTS (SELECT 1 FROM market_offers WHERE id = ? AND status = 'open' AND seller_wallet = ?)", offerId, wallet),
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
        db.prepare("UPDATE market_offers SET status = 'cancelled', closed_at = CURRENT_TIMESTAMP WHERE id = ?").bind(offerId),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (!results) continue;
      return json(request, { ok: true, result: { offerId, returned: { [offer.give_item]: offer.give_amount } }, version: mine.version + 1, progress });
    }

    // accept
    if (offer.seller_wallet === wallet) return json(request, { ok: false, error: "You cannot accept your own offer." }, 409);
    if (!marketEligible(mine.progress, env)) { await logRisk(env, request, wallet, "market_not_eligible", "accept " + offerId); return notEligibleError(request, env); }
    const seller = await readProgressRow(db, offer.seller_wallet);
    if (!seller) return json(request, { ok: false, error: "This offer is no longer available." }, 409);
    if (itemCount(mine.progress, offer.want_item) < offer.want_amount) {
      return json(request, { ok: false, error: "You do not have enough " + offer.want_item + "." }, 409);
    }
    if (tradeableCount(mine.progress, offer.want_item) < offer.want_amount) {
      await logRisk(env, request, wallet, "starter_items_blocked", "market accept " + offerId);
      return json(request, { ok: false, starterLocked: true, error: "Starter items cannot be used to pay. You can pay with up to " + tradeableCount(mine.progress, offer.want_item) + " " + offer.want_item + "." }, 409);
    }
    const fee = marketFee(offer);
    const buyerProgress = mine.progress;
    addItem(buyerProgress, offer.want_item, -offer.want_amount);
    addItem(buyerProgress, offer.give_item, offer.give_amount - (offer.give_item === "crystal" ? fee : 0));
    const sellerProgress = seller.progress;
    addItem(sellerProgress, offer.want_item, offer.want_amount - (offer.want_item === "crystal" ? fee : 0));
    const results = await runGuardedBatch(db, [
      guardStatement(db, "EXISTS (SELECT 1 FROM market_offers WHERE id = ? AND status = 'open')", offerId),
      guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
      guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", offer.seller_wallet, seller.version),
      db.prepare("UPDATE market_offers SET status = 'filled', buyer_wallet = ?, fee = ?, closed_at = CURRENT_TIMESTAMP WHERE id = ?").bind(wallet, fee, offerId),
      updateProgressStatement(db, wallet, buyerProgress),
      updateProgressStatement(db, offer.seller_wallet, sellerProgress)
    ]);
    if (!results) continue;
    const ratio = tradeRatio(offer);
    if (ratio >= 10) await logRisk(env, request, wallet, "lopsided_trade", "offer " + offerId + " seller " + offer.seller_wallet + " ratio " + Math.round(ratio));
    return json(request, {
      ok: true,
      result: { offerId, paid: { [offer.want_item]: offer.want_amount }, received: { [offer.give_item]: offer.give_amount - (offer.give_item === "crystal" ? fee : 0) }, fee },
      version: mine.version + 1,
      progress: buyerProgress
    });
  }
  return json(request, { ok: false, error: "The market is busy. Please try again." }, 409);
}

// ---- KLV market ------------------------------------------------------------------------------
// A seller lists materials for a KLV price; the server holds the materials. A buyer reserves the
// offer, then signs ONE Klever transaction with two KLV transfers: the price minus the fee to the
// seller and the fee to the game's fee wallet. The server checks the confirmed transaction on the
// Klever API before it delivers the materials. The game never holds KLV or private keys.
const KLV_ITEMS = ["stone", "copper", "iron"];
const KLV_UNITS = 1000000; // KLV has 6 decimals
const KLV_MAX_PRICE_UNITS = 1000000 * KLV_UNITS;
const KLV_RESERVATION_SECONDS = 10 * 60;
// After a reservation expires, nobody else can reserve for this long, so a buyer who paid at the
// last moment still has time for the confirmation to arrive.
const KLV_RESERVATION_GRACE_SECONDS = 5 * 60;
const KLV_MAX_ACTIVE_RESERVATIONS = 2;
const KLV_TX_HASH = /^[0-9a-f]{64}$/;

function klvConfig(env) {
  const feeWallet = typeof env.KLV_FEE_WALLET === "string" ? env.KLV_FEE_WALLET.trim() : "";
  const bps = env.KLV_FEE_BPS === undefined || env.KLV_FEE_BPS === "" ? 300 : Number(env.KLV_FEE_BPS);
  const minUnits = env.KLV_MIN_PRICE_UNITS === undefined || env.KLV_MIN_PRICE_UNITS === "" ? KLV_UNITS : Number(env.KLV_MIN_PRICE_UNITS);
  const enabled = !!decodeKleverAddress(feeWallet) && Number.isInteger(bps) && bps >= 0 && bps <= 2000 &&
    Number.isInteger(minUnits) && minUnits >= 1;
  return { enabled, feeWallet, bps, minUnits, api: (env.KLEVER_API || "https://api.mainnet.klever.org").replace(/\/+$/, "") };
}
// Fee rounds down so the buyer never pays more than the shown percentage.
function klvSplit(priceUnits, bps) {
  const fee = Math.floor(priceUnits * bps / 10000);
  return { fee, seller: priceUnits - fee };
}
function formatKlv(units) {
  const whole = Math.floor(units / KLV_UNITS), frac = String(units % KLV_UNITS).padStart(6, "0").replace(/0+$/, "");
  return frac ? whole + "." + frac : String(whole);
}
// "12", "12.5" or 12.5 -> units. Up to 6 decimals.
function parseKlvUnits(value) {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const m = text.match(/^(\d{1,7})(?:\.(\d{1,6}))?$/);
  if (!m) return null;
  const units = Number(m[1]) * KLV_UNITS + Number((m[2] || "").padEnd(6, "0"));
  return Number.isSafeInteger(units) && units > 0 && units <= KLV_MAX_PRICE_UNITS ? units : null;
}
function randomId() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}
function nowSeconds() { return Math.floor(Date.now() / 1000); }

// The reservation that currently blocks the offer (not yet expired, or still in its grace time).
async function liveReservation(db, offerId, now) {
  return db.prepare(
    "SELECT * FROM klv_reservations WHERE offer_id = ? AND status = 'active' AND expires_at + ? > ? ORDER BY created_at DESC LIMIT 1"
  ).bind(offerId, KLV_RESERVATION_GRACE_SECONDS, now).first();
}
function publicReservation(r, now) {
  return {
    id: r.id,
    offerId: r.offer_id,
    memo: "SAVO:" + r.id,
    expiresAt: r.expires_at,
    secondsLeft: Math.max(0, r.expires_at - now),
    payments: [
      { receiver: r.seller_wallet, units: r.seller_units, klv: formatKlv(r.seller_units), role: "seller" },
      { receiver: r.fee_wallet, units: r.fee_units, klv: formatKlv(r.fee_units), role: "fee" }
    ].filter(p => p.units > 0)
  };
}

async function handleKlvMarketList(request, env) {
  const cfg = klvConfig(env);
  const session = await verifyPlayerSession(request, env);
  const viewer = session ? session.walletAddress : null;
  const now = nowSeconds();
  const rows = (await env.DB.prepare(
    "SELECT id, seller_wallet, give_item, give_amount, price_units, created_at FROM klv_offers WHERE status = 'open' ORDER BY id DESC LIMIT 100"
  ).all()).results || [];
  const offers = [];
  for (const row of rows) {
    const live = await liveReservation(env.DB, row.id, now);
    const split = klvSplit(row.price_units, cfg.bps);
    offers.push({
      id: row.id,
      seller_tag: walletTag(row.seller_wallet),
      mine: !!viewer && row.seller_wallet === viewer,
      give_item: row.give_item,
      give_amount: row.give_amount,
      price_klv: formatKlv(row.price_units),
      seller_klv: formatKlv(split.seller),
      fee_klv: formatKlv(split.fee),
      reserved: !!live,
      reserved_by_me: !!live && !!viewer && live.buyer_wallet === viewer,
      reservation: live && viewer && live.buyer_wallet === viewer ? publicReservation(live, now) : null,
      created_at: row.created_at
    });
  }
  return json(request, {
    ok: true, enabled: cfg.enabled, feePercent: cfg.bps / 100, minPriceKlv: formatKlv(cfg.minUnits),
    reservationMinutes: KLV_RESERVATION_SECONDS / 60, offers
  });
}

// Reads a Klever transaction. Returns { found: false } while it is not indexed yet.
async function fetchKleverTransaction(cfg, hash) {
  const response = await fetch(cfg.api + "/v1.0/transaction/" + hash, { headers: { Accept: "application/json" } });
  if (response.status === 404) return { found: false };
  let body = null;
  try { body = await response.json(); } catch {}
  const tx = body && body.data && body.data.transaction;
  if (!response.ok || !tx) {
    if (response.status >= 500 || response.status === 400 || (body && /not found/i.test(String(body.error || "")))) return { found: false };
    throw new Error("Klever API error " + response.status);
  }
  return { found: true, tx };
}
function decodeTxData(entry) {
  const out = [String(entry)];
  try { if (/^[A-Za-z0-9+/=_-]+$/.test(entry)) out.push(new TextDecoder().decode(decodeBase64Url(String(entry).replace(/=+$/, "")))); } catch {}
  if (/^(?:[0-9a-fA-F]{2})+$/.test(entry)) {
    const bytes = new Uint8Array(entry.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(entry.slice(i * 2, i * 2 + 2), 16);
    out.push(new TextDecoder().decode(bytes));
  }
  return out;
}
// The token of transfer contract number `index`. Klever's API sometimes leaves assetId out of the
// contract for plain KLV transfers; then the matching Transfer receipt (same contract index,
// sender, receiver and amount) says which token actually moved. No assetId anywhere -> null.
function transferAsset(tx, index) {
  const c = Array.isArray(tx.contract) ? tx.contract[index] : null;
  const p = c && c.parameter;
  if (!p) return null;
  if (typeof p.assetId === "string" && p.assetId) return p.assetId;
  const receipts = Array.isArray(tx.receipts) ? tx.receipts : [];
  const r = receipts.find(x => x && Number(x.type) === 0 && Number(x.cID) === index && x.from === tx.sender &&
    x.to === p.toAddress && Number(x.value) === Number(p.amount) && typeof x.assetId === "string");
  return r ? r.assetId : null;
}

// Checks that the transaction is exactly the payment the reservation asked for.
function checkKlvPayment(tx, reservation) {
  if (tx.status !== "success" || (tx.resultCode && tx.resultCode !== "Ok")) return "The payment failed on the blockchain.";
  if (tx.sender !== reservation.buyer_wallet) return "The payment was not sent from your signed-in wallet.";
  const ts = Number(tx.timestamp);
  if (!Number.isFinite(ts) || ts < reservation.created_at - 60) return "This payment is older than the reservation.";
  const contracts = Array.isArray(tx.contract) ? tx.contract : [];
  const expected = [
    { to: reservation.seller_wallet, units: reservation.seller_units },
    { to: reservation.fee_wallet, units: reservation.fee_units }
  ].filter(p => p.units > 0);
  if (contracts.length !== expected.length) return "The payment does not match the offer.";
  const left = [...expected];
  for (const [index, c] of contracts.entries()) {
    const p = c && c.parameter;
    if (!p || Number(c.type) !== 0 || transferAsset(tx, index) !== "KLV") return "The payment does not match the offer.";
    const i = left.findIndex(e => e.to === p.toAddress && Number(p.amount) === e.units);
    if (i === -1) return "The payment does not match the offer.";
    left.splice(i, 1);
  }
  // The memo is optional, but a memo for a different reservation is refused.
  const memos = (Array.isArray(tx.data) ? tx.data : []).flatMap(decodeTxData).filter(t => t.startsWith("SAVO:"));
  if (memos.length && !memos.includes("SAVO:" + reservation.id)) return "This payment belongs to a different reservation.";
  return null;
}

async function handleKlvMarketAction(request, env, action) {
  if (!env.PLAYER_SESSION_SECRET) return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  const cfg = klvConfig(env);
  if (!cfg.enabled) return json(request, { ok: false, error: "KLV trading is not open yet." }, 503);
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "Sign in with Klever Wallet to trade." }, 401);
  const wallet = session.walletAddress;
  const limit = await checkChatRateLimit(env.DB, request, "action", 60);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);

  let body = {};
  const text = await request.text();
  if (text.length > 1024) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
  const db = env.DB;

  for (let attempt = 0; attempt < 3; attempt++) {
    const now = nowSeconds();

    if (action === "create") {
      const mine = await readProgressRow(db, wallet);
      if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);
      const item = body.giveItem, amount = marketInt(body.giveAmount), units = parseKlvUnits(body.priceKlv);
      if (!KLV_ITEMS.includes(item)) return json(request, { ok: false, error: "Only stone, copper and iron can be sold for KLV." }, 400);
      if (!amount) return json(request, { ok: false, error: "Amounts must be whole numbers from 1 to 1,000,000." }, 400);
      if (!units) return json(request, { ok: false, error: "Enter a KLV price (up to 6 decimals)." }, 400);
      if (units < cfg.minUnits) return json(request, { ok: false, error: "The minimum price is " + formatKlv(cfg.minUnits) + " KLV." }, 400);
      if (wallet === cfg.feeWallet) return json(request, { ok: false, error: "The fee wallet cannot sell for KLV." }, 409);
      if (!marketEligible(mine.progress, env)) { await logRisk(env, request, wallet, "market_not_eligible", "klv create"); return notEligibleError(request, env); }
      if (itemCount(mine.progress, item) < amount) return json(request, { ok: false, error: "You do not have enough " + item + "." }, 409);
      if (tradeableCount(mine.progress, item) < amount) {
        await logRisk(env, request, wallet, "starter_items_blocked", "klv create " + amount + " " + item);
        return json(request, { ok: false, starterLocked: true, error: "Starter items cannot be sold. You can sell up to " + tradeableCount(mine.progress, item) + " " + item + "." }, 409);
      }
      const progress = mine.progress;
      addItem(progress, item, -amount);
      const results = await runGuardedBatch(db, [
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
        guardStatement(db, "(SELECT COUNT(*) FROM klv_offers WHERE seller_wallet = ? AND status = 'open') < ?", wallet, MARKET_MAX_OPEN_PER_WALLET),
        db.prepare("INSERT INTO klv_offers (seller_wallet, give_item, give_amount, price_units) VALUES (?, ?, ?, ?)").bind(wallet, item, amount, units),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (!results) {
        const open = await db.prepare("SELECT COUNT(*) AS n FROM klv_offers WHERE seller_wallet = ? AND status = 'open'").bind(wallet).first();
        if (open && open.n >= MARKET_MAX_OPEN_PER_WALLET) return json(request, { ok: false, error: "You can have up to 10 open KLV offers." }, 409);
        continue;
      }
      const offerId = Number(results[2].meta && results[2].meta.last_row_id);
      return json(request, { ok: true, result: { offerId }, version: mine.version + 1, progress });
    }

    if (action === "confirm") {
      const reservationId = typeof body.reservationId === "string" ? body.reservationId : "";
      const txHash = typeof body.txHash === "string" ? body.txHash.trim().toLowerCase() : "";
      if (!/^[0-9a-f]{24}$/.test(reservationId) || !KLV_TX_HASH.test(txHash)) return json(request, { ok: false, error: "Invalid payment details." }, 400);
      const reservation = await db.prepare("SELECT * FROM klv_reservations WHERE id = ?").bind(reservationId).first();
      if (!reservation || reservation.buyer_wallet !== wallet) return json(request, { ok: false, error: "Unknown reservation." }, 404);
      const used = await db.prepare("SELECT * FROM klv_payments WHERE tx_hash = ?").bind(txHash).first();
      if (!used && await paymentHashUsed(db, txHash)) return json(request, { ok: false, error: "This payment was already used." }, 409);
      if (used) {
        if (used.reservation_id === reservationId && used.status === "delivered") {
          const mine = await readProgressRow(db, wallet);
          return json(request, { ok: true, result: { offerId: reservation.offer_id, alreadyDelivered: true }, version: mine && mine.version, progress: mine && mine.progress });
        }
        return json(request, { ok: false, error: "This payment was already used." }, 409);
      }
      let lookup;
      try { lookup = await fetchKleverTransaction(cfg, txHash); }
      catch { return json(request, { ok: false, pending: true, error: "Could not reach the Klever network. Trying again…" }, 202); }
      if (!lookup.found) return json(request, { ok: false, pending: true, error: "Waiting for the blockchain to confirm the payment…" }, 202);
      const problem = checkKlvPayment(lookup.tx, reservation);
      if (problem) return json(request, { ok: false, error: problem }, 409);

      const offer = await db.prepare("SELECT * FROM klv_offers WHERE id = ?").bind(reservation.offer_id).first();
      const live = await liveReservation(db, reservation.offer_id, now);
      const deliverable = offer && offer.status === "open" && (!live || live.id === reservationId);
      if (!deliverable) {
        // Paid, but the offer went to someone else first. Recorded for a manual refund.
        await db.batch([
          db.prepare("INSERT OR IGNORE INTO klv_payments (tx_hash, reservation_id, offer_id, buyer_wallet, status) VALUES (?, ?, ?, ?, 'refund_needed')")
            .bind(txHash, reservationId, reservation.offer_id, wallet),
          db.prepare("INSERT OR IGNORE INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'klv-market-refund', ?, ?)").bind(txHash, reservationId, wallet)
        ]);
        return json(request, { ok: false, error: "Your payment arrived after this offer was closed. It has been recorded; please contact SAVO support with transaction " + txHash + "." }, 409);
      }
      const mine = await readProgressRow(db, wallet);
      if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);
      const progress = mine.progress;
      addItem(progress, offer.give_item, offer.give_amount);
      const results = await runGuardedBatch(db, [
        guardStatement(db, "EXISTS (SELECT 1 FROM klv_offers WHERE id = ? AND status = 'open')", offer.id),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_payments WHERE tx_hash = ?)", txHash),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM used_payments WHERE tx_hash = ?)", txHash),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_reservations WHERE offer_id = ? AND status = 'active' AND id <> ? AND expires_at + ? > ?)", offer.id, reservationId, KLV_RESERVATION_GRACE_SECONDS, now),
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
        db.prepare("UPDATE klv_offers SET status = 'sold', buyer_wallet = ?, tx_hash = ?, closed_at = CURRENT_TIMESTAMP WHERE id = ?").bind(wallet, txHash, offer.id),
        db.prepare("UPDATE klv_reservations SET status = CASE WHEN id = ? THEN 'paid' ELSE 'closed' END WHERE offer_id = ? AND status = 'active'").bind(reservationId, offer.id),
        db.prepare("INSERT INTO klv_payments (tx_hash, reservation_id, offer_id, buyer_wallet, status) VALUES (?, ?, ?, ?, 'delivered')").bind(txHash, reservationId, offer.id, wallet),
        db.prepare("INSERT INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'klv-market', ?, ?)").bind(txHash, reservationId, wallet),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (!results) continue;
      return json(request, { ok: true, result: { offerId: offer.id, received: { [offer.give_item]: offer.give_amount }, txHash }, version: mine.version + 1, progress });
    }

    const offerId = Number(body.offerId);
    if (!Number.isInteger(offerId) || offerId < 1) return json(request, { ok: false, error: "Unknown offer." }, 400);
    const offer = await db.prepare("SELECT * FROM klv_offers WHERE id = ?").bind(offerId).first();
    if (!offer || offer.status !== "open") return json(request, { ok: false, error: "This offer is no longer available." }, 409);
    const live = await liveReservation(db, offerId, now);

    if (action === "cancel") {
      if (offer.seller_wallet !== wallet) return json(request, { ok: false, error: "Only the seller can cancel this offer." }, 403);
      if (live) return json(request, { ok: false, error: "A buyer is paying for this offer right now. Try again in a few minutes." }, 409);
      const mine = await readProgressRow(db, wallet);
      if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);
      const progress = mine.progress;
      addItem(progress, offer.give_item, offer.give_amount);
      const results = await runGuardedBatch(db, [
        guardStatement(db, "EXISTS (SELECT 1 FROM klv_offers WHERE id = ? AND status = 'open' AND seller_wallet = ?)", offerId, wallet),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_reservations WHERE offer_id = ? AND status = 'active' AND expires_at + ? > ?)", offerId, KLV_RESERVATION_GRACE_SECONDS, now),
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
        db.prepare("UPDATE klv_offers SET status = 'cancelled', closed_at = CURRENT_TIMESTAMP WHERE id = ?").bind(offerId),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (!results) continue;
      return json(request, { ok: true, result: { offerId, returned: { [offer.give_item]: offer.give_amount } }, version: mine.version + 1, progress });
    }

    if (action === "reserve") {
      if (offer.seller_wallet === wallet) return json(request, { ok: false, error: "You cannot buy your own offer." }, 409);
      if (live) {
        if (live.buyer_wallet === wallet && live.expires_at > now) return json(request, { ok: true, result: { reservation: publicReservation(live, now) } });
        if (live.buyer_wallet === wallet) return json(request, { ok: false, error: "Your reservation expired. If you already paid, wait for the confirmation; otherwise try again in a few minutes." }, 409);
        return json(request, { ok: false, error: "Another player is paying for this offer. Try again in a few minutes." }, 409);
      }
      const buyer = await readProgressRow(db, wallet);
      if (!buyer) return json(request, { ok: false, error: "Sync your progress first." }, 409);
      if (!marketEligible(buyer.progress, env)) { await logRisk(env, request, wallet, "market_not_eligible", "klv reserve " + offerId); return notEligibleError(request, env); }
      const split = klvSplit(offer.price_units, cfg.bps);
      const id = randomId();
      const results = await runGuardedBatch(db, [
        guardStatement(db, "EXISTS (SELECT 1 FROM klv_offers WHERE id = ? AND status = 'open')", offerId),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_reservations WHERE offer_id = ? AND status = 'active' AND expires_at + ? > ?)", offerId, KLV_RESERVATION_GRACE_SECONDS, now),
        guardStatement(db, "(SELECT COUNT(*) FROM klv_reservations WHERE buyer_wallet = ? AND status = 'active' AND expires_at > ?) < ?", wallet, now, KLV_MAX_ACTIVE_RESERVATIONS),
        db.prepare("INSERT INTO klv_reservations (id, offer_id, buyer_wallet, seller_wallet, seller_units, fee_wallet, fee_units, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(id, offerId, wallet, offer.seller_wallet, split.seller, cfg.feeWallet, split.fee, now, now + KLV_RESERVATION_SECONDS)
      ]);
      if (!results) {
        const n = await db.prepare("SELECT COUNT(*) AS n FROM klv_reservations WHERE buyer_wallet = ? AND status = 'active' AND expires_at > ?").bind(wallet, now).first();
        if (n && n.n >= KLV_MAX_ACTIVE_RESERVATIONS) return json(request, { ok: false, error: "Finish or wait for your other reservations first." }, 409);
        continue;
      }
      const reservation = await db.prepare("SELECT * FROM klv_reservations WHERE id = ?").bind(id).first();
      return json(request, { ok: true, result: { reservation: publicReservation(reservation, now) } });
    }
    return json(request, { ok: false, error: "Unknown action." }, 404);
  }
  return json(request, { ok: false, error: "The market is busy. Please try again." }, 409);
}

// ---- Shop (Phase 2): pickaxe packs paid in KLV to SHOP_RECEIVER_WALLET --------------------------
// Off unless SHOP_ENABLED is "true", SHOP_RECEIVER_WALLET is a valid klv1 address and the product
// has a price in SHOP_PRICES (JSON, KLV per product, e.g. {"pickaxes_10":"125"}).
const SHOP_PRODUCTS = {
  pickaxes_10: { name: "10 pickaxes", pickaxes: 10 },
  pickaxes_100: { name: "100 pickaxes", pickaxes: 100 },
  pickaxes_1000: { name: "1,000 pickaxes", pickaxes: 1000 }
};
const SHOP_ORDER_SECONDS = 10 * 60;
const SHOP_MAX_PENDING_ORDERS = 5;

function shopConfig(env) {
  const receiver = typeof env.SHOP_RECEIVER_WALLET === "string" ? env.SHOP_RECEIVER_WALLET.trim() : "";
  let prices = {};
  try { prices = env.SHOP_PRICES ? JSON.parse(env.SHOP_PRICES) : {}; } catch { prices = {}; }
  const units = {};
  for (const id of Object.keys(SHOP_PRODUCTS)) {
    const u = prices && prices[id] !== undefined ? parseKlvUnits(String(prices[id])) : null;
    if (u) units[id] = u;
  }
  const receiverOk = !!decodeKleverAddress(receiver);
  // Test mode: with SHOP_ENABLED off, the shop works ONLY for the wallets in SHOP_TEST_WALLETS
  // (comma-separated klv1 addresses). Everyone else sees it closed.
  const testWallets = (typeof env.SHOP_TEST_WALLETS === "string" ? env.SHOP_TEST_WALLETS : "")
    .split(",").map(w => w.trim()).filter(w => decodeKleverAddress(w));
  const enabled = env.SHOP_ENABLED === "true" && receiverOk;
  const testMode = !enabled && receiverOk && testWallets.length > 0;
  const openFor = wallet => enabled || (testMode && !!wallet && testWallets.includes(wallet));
  return { enabled, testMode, openFor, receiver, units, api: (env.KLEVER_API || "https://api.mainnet.klever.org").replace(/\/+$/, "") };
}
async function paymentHashUsed(db, txHash) {
  const a = await db.prepare("SELECT 1 AS x FROM used_payments WHERE tx_hash = ?").bind(txHash).first();
  if (a) return true;
  const b = await db.prepare("SELECT 1 AS x FROM klv_payments WHERE tx_hash = ?").bind(txHash).first();
  return !!b;
}
function publicOrder(o, now) {
  return {
    id: o.id, product: o.product, memo: "SAVO:" + o.id, receiver: o.receiver,
    units: o.price_units, klv: formatKlv(o.price_units),
    expiresAt: o.expires_at, secondsLeft: Math.max(0, o.expires_at - now), status: o.status
  };
}
// The memo is REQUIRED for shop orders: the transaction must carry exactly this order's reference.
function checkShopPayment(tx, order) {
  if (tx.status !== "success" || (tx.resultCode && tx.resultCode !== "Ok")) return "The payment failed on the blockchain.";
  if (tx.sender !== order.wallet) return "The payment was not sent from your signed-in wallet.";
  const ts = Number(tx.timestamp);
  if (!Number.isFinite(ts) || ts < order.created_at - 60) return "This payment is older than the order.";
  const contracts = Array.isArray(tx.contract) ? tx.contract : [];
  if (contracts.length !== 1) return "The payment does not match the order.";
  const c = contracts[0], p = c && c.parameter;
  if (!p || Number(c.type) !== 0 || transferAsset(tx, 0) !== "KLV" || p.toAddress !== order.receiver || Number(p.amount) !== order.price_units) {
    return "The payment does not match the order.";
  }
  const memos = (Array.isArray(tx.data) ? tx.data : []).flatMap(decodeTxData);
  if (!memos.includes("SAVO:" + order.id)) return "The payment does not carry this order's reference.";
  return null;
}

async function handleShopProducts(request, env) {
  const cfg = shopConfig(env);
  let open = cfg.enabled;
  if (!open && cfg.testMode) {
    const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
    open = cfg.openFor(session && session.walletAddress);
  }
  // Prices are only shown to someone who can buy.
  const products = Object.entries(SHOP_PRODUCTS).map(([id, p]) => ({
    id, name: p.name, pickaxes: p.pickaxes,
    price_klv: open && cfg.units[id] ? formatKlv(cfg.units[id]) : null,
    available: open && !!cfg.units[id]
  }));
  const bonus = miningBonusConfig(env);
  return json(request, { ok: true, enabled: open, testMode: open && !cfg.enabled, products, mining: { bonusMax: bonus.max, dailyCap: bonus.dailyCap, formula: "min(max, 1 + log10(1 + pickaxes))" } });
}

async function handleShopAction(request, env, action) {
  if (!env.PLAYER_SESSION_SECRET) return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  const cfg = shopConfig(env);
  if (!cfg.enabled && !cfg.testMode) return json(request, { ok: false, error: "The shop is not open yet." }, 503);
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: cfg.enabled ? "Sign in with Klever Wallet to buy." : "The shop is not open yet." }, cfg.enabled ? 401 : 503);
  const wallet = session.walletAddress;
  if (!cfg.openFor(wallet)) return json(request, { ok: false, error: "The shop is not open yet." }, 503);
  const limit = await checkChatRateLimit(env.DB, request, "action", 60);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);
  let body = {};
  const text = await request.text();
  if (text.length > 1024) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
  const db = env.DB;
  const now = nowSeconds();

  if (action === "order") {
    const product = body.product;
    if (!Object.prototype.hasOwnProperty.call(SHOP_PRODUCTS, product) || !cfg.units[product]) return json(request, { ok: false, error: "This product is not for sale." }, 400);
    if (wallet === cfg.receiver) return json(request, { ok: false, error: "The shop wallet cannot buy from the shop." }, 409);
    if (!(await readProgressRow(db, wallet))) return json(request, { ok: false, error: "Sync your progress first." }, 409);
    const id = randomId();
    const results = await runGuardedBatch(db, [
      guardStatement(db, "(SELECT COUNT(*) FROM shop_orders WHERE wallet = ? AND status = 'pending' AND expires_at > ?) < ?", wallet, now, SHOP_MAX_PENDING_ORDERS),
      db.prepare("INSERT INTO shop_orders (id, wallet, product, price_units, receiver, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(id, wallet, product, cfg.units[product], cfg.receiver, now, now + SHOP_ORDER_SECONDS)
    ]);
    if (!results) return json(request, { ok: false, error: "Finish or wait for your other orders first." }, 409);
    const order = await db.prepare("SELECT * FROM shop_orders WHERE id = ?").bind(id).first();
    return json(request, { ok: true, result: { order: publicOrder(order, now) } });
  }

  if (action === "confirm") {
    const orderId = typeof body.orderId === "string" ? body.orderId : "";
    const txHash = typeof body.txHash === "string" ? body.txHash.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{24}$/.test(orderId) || !KLV_TX_HASH.test(txHash)) return json(request, { ok: false, error: "Invalid payment details." }, 400);
    const order = await db.prepare("SELECT * FROM shop_orders WHERE id = ?").bind(orderId).first();
    if (!order || order.wallet !== wallet || !Object.prototype.hasOwnProperty.call(SHOP_PRODUCTS, order.product)) return json(request, { ok: false, error: "Unknown order." }, 404);
    if (order.status === "delivered") {
      if (order.tx_hash === txHash) {
        const mine = await readProgressRow(db, wallet);
        return json(request, { ok: true, result: { orderId, alreadyDelivered: true }, version: mine && mine.version, progress: mine && mine.progress });
      }
      return json(request, { ok: false, error: "This order was already paid with another transaction." }, 409);
    }
    if (await paymentHashUsed(db, txHash)) return json(request, { ok: false, error: "This payment was already used." }, 409);
    let lookup;
    try { lookup = await fetchKleverTransaction(cfg, txHash); }
    catch { return json(request, { ok: false, pending: true, error: "Could not reach the Klever network. Trying again…" }, 202); }
    if (!lookup.found) return json(request, { ok: false, pending: true, error: "Waiting for the blockchain to confirm the payment…" }, 202);
    const problem = checkShopPayment(lookup.tx, order);
    if (problem) return json(request, { ok: false, error: problem }, 409);

    // A valid payment is delivered even if the order expired meanwhile: the player paid for it.
    const product = SHOP_PRODUCTS[order.product];
    for (let attempt = 0; attempt < 3; attempt++) {
      const mine = await readProgressRow(db, wallet);
      if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);
      const progress = mine.progress;
      progress.miners.pickaxeCount += product.pickaxes;
      const results = await runGuardedBatch(db, [
        guardStatement(db, "EXISTS (SELECT 1 FROM shop_orders WHERE id = ? AND wallet = ? AND status = 'pending')", orderId, wallet),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM used_payments WHERE tx_hash = ?)", txHash),
        guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_payments WHERE tx_hash = ?)", txHash),
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
        db.prepare("UPDATE shop_orders SET status = 'delivered', tx_hash = ?, delivered_at = CURRENT_TIMESTAMP WHERE id = ?").bind(txHash, orderId),
        db.prepare("INSERT INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'shop', ?, ?)").bind(txHash, orderId, wallet),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (results) {
        return json(request, { ok: true, result: { orderId, product: order.product, received: { pickaxes: product.pickaxes }, txHash }, version: mine.version + 1, progress });
      }
      const again = await db.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").bind(orderId).first();
      if (again && again.status === "delivered") {
        if (again.tx_hash === txHash) {
          const now2 = await readProgressRow(db, wallet);
          return json(request, { ok: true, result: { orderId, alreadyDelivered: true }, version: now2 && now2.version, progress: now2 && now2.progress });
        }
        return json(request, { ok: false, error: "This order was already paid with another transaction." }, 409);
      }
      if (await paymentHashUsed(db, txHash)) return json(request, { ok: false, error: "This payment was already used." }, 409);
    }
    return json(request, { ok: false, error: "The shop is busy. Please try again." }, 409);
  }
  return json(request, { ok: false, error: "Unknown action." }, 404);
}

// ---- Swamp Defense weapon shop ---------------------------------------------------------------------
// Swamp Defense weapons are bought with KLV only, once per wallet, and stay owned forever. The server
// only records WHO OWNS WHICH WEAPON (delivered rows in shop_orders with product "sdw:<id>"); the game
// itself is practice and gives no SAVO, KLV or items. Weapons play differently but are not stronger than
// the free rifle, so every level stays beatable without buying anything.
//
// CLOSED unless SWAMP_WEAPONS_ENABLED is "true" (or SWAMP_WEAPONS_TEST_WALLETS lists test wallets), a
// valid receiver wallet exists (SWAMP_WEAPONS_RECEIVER_WALLET, else SHOP_RECEIVER_WALLET) and the weapon
// has a price in SWAMP_WEAPON_PRICES (JSON, KLV), e.g. {"smg":"100","harpoon":"150","flamer":"200"}.
const SWAMP_WEAPONS = {
  smg: { name: "Swamp SMG", style: "Very fast bursts" },
  harpoon: { name: "Harpoon Gun", style: "Pierces through a whole line" },
  flamer: { name: "Flamethrower", style: "Short-range fire cone" }
};
const SWAMP_PREFIX = "sdw:";
function swampWeaponConfig(env) {
  const pick = v => (typeof v === "string" ? v.trim() : "");
  const receiver = pick(env.SWAMP_WEAPONS_RECEIVER_WALLET) || pick(env.SHOP_RECEIVER_WALLET);
  let prices = {};
  try { prices = env.SWAMP_WEAPON_PRICES ? JSON.parse(env.SWAMP_WEAPON_PRICES) : {}; } catch { prices = {}; }
  const units = {};
  for (const id of Object.keys(SWAMP_WEAPONS)) {
    const u = prices && typeof prices === "object" && prices[id] !== undefined ? parseKlvUnits(String(prices[id])) : null;
    if (u) units[id] = u;
  }
  const receiverOk = !!decodeKleverAddress(receiver);
  const testWallets = pick(env.SWAMP_WEAPONS_TEST_WALLETS).split(",").map(w => w.trim()).filter(w => decodeKleverAddress(w));
  const enabled = env.SWAMP_WEAPONS_ENABLED === "true" && receiverOk;
  const testMode = !enabled && receiverOk && testWallets.length > 0;
  const openFor = wallet => enabled || (testMode && !!wallet && testWallets.includes(wallet));
  return { enabled, testMode, openFor, receiver, units, api: (env.KLEVER_API || "https://api.mainnet.klever.org").replace(/\/+$/, "") };
}
async function swampOwned(db, wallet) {
  const rows = await db.prepare("SELECT DISTINCT product FROM shop_orders WHERE wallet = ? AND status = 'delivered' AND product LIKE 'sdw:%'").bind(wallet).all();
  return (rows.results || []).map(r => String(r.product).slice(SWAMP_PREFIX.length)).filter(id => Object.prototype.hasOwnProperty.call(SWAMP_WEAPONS, id)).sort();
}
function publicSwampOrder(o, now) {
  const p = publicOrder(o, now);
  return { ...p, product: undefined, weapon: String(o.product).slice(SWAMP_PREFIX.length) };
}

async function handleSwampWeaponList(request, env) {
  const cfg = swampWeaponConfig(env);
  const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
  const wallet = session && session.walletAddress;
  const open = cfg.openFor(wallet);
  // Ownership is shown to every signed-in player, even while the shop is closed (bought weapons stay).
  const owned = wallet ? await swampOwned(env.DB, wallet) : [];
  const weapons = Object.entries(SWAMP_WEAPONS).map(([id, w]) => ({
    id, name: w.name, style: w.style, owned: owned.includes(id),
    price_klv: open && cfg.units[id] ? formatKlv(cfg.units[id]) : null,
    available: open && !!cfg.units[id] && !owned.includes(id)
  }));
  return json(request, { ok: true, enabled: open, testMode: open && !cfg.enabled, signedIn: !!wallet, owned, weapons });
}

async function handleSwampWeaponAction(request, env, action) {
  if (!env.PLAYER_SESSION_SECRET) return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  const cfg = swampWeaponConfig(env);
  if (!cfg.enabled && !cfg.testMode) return json(request, { ok: false, error: "The weapon shop is not open yet." }, 503);
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: cfg.enabled ? "Sign in with Klever Wallet to buy." : "The weapon shop is not open yet." }, cfg.enabled ? 401 : 503);
  const wallet = session.walletAddress;
  if (!cfg.openFor(wallet)) return json(request, { ok: false, error: "The weapon shop is not open yet." }, 503);
  const limit = await checkChatRateLimit(env.DB, request, "action", 60);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);
  let body = {};
  const text = await request.text();
  if (text.length > 1024) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
  const db = env.DB;
  const now = nowSeconds();

  if (action === "order") {
    const weapon = body.weapon;
    if (typeof weapon !== "string" || !Object.prototype.hasOwnProperty.call(SWAMP_WEAPONS, weapon) || !cfg.units[weapon]) {
      return json(request, { ok: false, error: "This weapon is not for sale." }, 400);
    }
    if (wallet === cfg.receiver) return json(request, { ok: false, error: "The shop wallet cannot buy from the shop." }, 409);
    const product = SWAMP_PREFIX + weapon;
    if ((await swampOwned(db, wallet)).includes(weapon)) return json(request, { ok: false, error: "You already own this weapon." }, 409);
    // One open order per weapon: asking again returns the same order (same price, same reference).
    const open = await db.prepare("SELECT * FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1")
      .bind(wallet, product, now).first();
    if (open) return json(request, { ok: true, result: { order: publicSwampOrder(open, now), reused: true } });
    const id = randomId();
    const results = await runGuardedBatch(db, [
      guardStatement(db, "(SELECT COUNT(*) FROM shop_orders WHERE wallet = ? AND status = 'pending' AND expires_at > ?) < ?", wallet, now, SHOP_MAX_PENDING_ORDERS),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'pending' AND expires_at > ?)", wallet, product, now),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'delivered')", wallet, product),
      db.prepare("INSERT INTO shop_orders (id, wallet, product, price_units, receiver, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(id, wallet, product, cfg.units[weapon], cfg.receiver, now, now + SHOP_ORDER_SECONDS)
    ]);
    if (!results) return json(request, { ok: false, error: "Finish or wait for your other orders first." }, 409);
    const order = await db.prepare("SELECT * FROM shop_orders WHERE id = ?").bind(id).first();
    return json(request, { ok: true, result: { order: publicSwampOrder(order, now) } });
  }

  if (action === "confirm") {
    const orderId = typeof body.orderId === "string" ? body.orderId : "";
    const txHash = typeof body.txHash === "string" ? body.txHash.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{24}$/.test(orderId) || !KLV_TX_HASH.test(txHash)) return json(request, { ok: false, error: "Invalid payment details." }, 400);
    const order = await db.prepare("SELECT * FROM shop_orders WHERE id = ?").bind(orderId).first();
    if (!order || order.wallet !== wallet || !String(order.product).startsWith(SWAMP_PREFIX)) return json(request, { ok: false, error: "Unknown order." }, 404);
    const weapon = String(order.product).slice(SWAMP_PREFIX.length);
    if (order.status === "delivered") {
      if (order.tx_hash === txHash) return json(request, { ok: true, result: { orderId, weapon, alreadyDelivered: true }, owned: await swampOwned(db, wallet) });
      return json(request, { ok: false, error: "This order was already paid with another transaction." }, 409);
    }
    if (order.status === "refund_needed") {
      return json(request, { ok: false, error: "You already owned this weapon when this payment arrived. It is recorded for a refund." }, 409);
    }
    // Another request may have just delivered this very order with this payment: answer as delivered.
    const usedNow = async () => {
      const cur = await db.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").bind(orderId).first();
      if (cur && cur.status === "delivered" && cur.tx_hash === txHash) return json(request, { ok: true, result: { orderId, weapon, alreadyDelivered: true }, owned: await swampOwned(db, wallet) });
      if (cur && cur.status === "refund_needed" && cur.tx_hash === txHash) return json(request, { ok: false, refundNeeded: true, error: "You already owned this weapon when this payment arrived. It is recorded for a refund." }, 409);
      return json(request, { ok: false, error: "This payment was already used." }, 409);
    };
    if (await paymentHashUsed(db, txHash)) return await usedNow();
    let lookup;
    try { lookup = await fetchKleverTransaction(cfg, txHash); }
    catch { return json(request, { ok: false, pending: true, error: "Could not reach the Klever network. Trying again…" }, 202); }
    if (!lookup.found) return json(request, { ok: false, pending: true, error: "Waiting for the blockchain to confirm the payment…" }, 202);
    const problem = checkShopPayment(lookup.tx, order);
    if (problem) return json(request, { ok: false, error: problem }, 409);

    const markUsed = db.prepare("INSERT INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'swamp-weapon', ?, ?)").bind(txHash, orderId, wallet);
    const notUsed = [
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM used_payments WHERE tx_hash = ?)", txHash),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_payments WHERE tx_hash = ?)", txHash)
    ];
    // A valid payment is honoured even if the order expired meanwhile: the player paid for it.
    const delivered = await runGuardedBatch(db, [
      guardStatement(db, "EXISTS (SELECT 1 FROM shop_orders WHERE id = ? AND wallet = ? AND status = 'pending')", orderId, wallet),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'delivered')", wallet, order.product),
      ...notUsed,
      db.prepare("UPDATE shop_orders SET status = 'delivered', tx_hash = ?, delivered_at = CURRENT_TIMESTAMP WHERE id = ?").bind(txHash, orderId),
      markUsed
    ]);
    if (delivered) return json(request, { ok: true, result: { orderId, weapon, txHash }, owned: await swampOwned(db, wallet) });

    const again = await db.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").bind(orderId).first();
    if (again && again.status === "delivered") {
      if (again.tx_hash === txHash) return json(request, { ok: true, result: { orderId, weapon, alreadyDelivered: true }, owned: await swampOwned(db, wallet) });
      return json(request, { ok: false, error: "This order was already paid with another transaction." }, 409);
    }
    if (await paymentHashUsed(db, txHash)) return await usedNow();
    // The weapon was already owned (paid through an older order): keep the payment on record for a refund.
    const refund = await runGuardedBatch(db, [
      guardStatement(db, "EXISTS (SELECT 1 FROM shop_orders WHERE id = ? AND wallet = ? AND status = 'pending')", orderId, wallet),
      ...notUsed,
      db.prepare("UPDATE shop_orders SET status = 'refund_needed', tx_hash = ? WHERE id = ?").bind(txHash, orderId),
      markUsed
    ]);
    if (refund) return json(request, { ok: false, refundNeeded: true, error: "You already owned this weapon when this payment arrived. It is recorded for a refund." }, 409);
    if (await paymentHashUsed(db, txHash)) return await usedNow();
    return json(request, { ok: false, error: "The shop is busy. Please try again." }, 409);
  }
  return json(request, { ok: false, error: "Unknown action." }, 404);
}

// ---- Pixel Arena outfits ---------------------------------------------------------------------------
// 24 outfits (6 heroes x 4 rarities), bought with KLV only, once per wallet, owned forever. LOOKS ONLY: they never
// change a fight. Same payment checks as the other shops; ownership = delivered rows in shop_orders, "skin:<hero>_<tier>".
//
// CLOSED unless ARENA_OUTFITS_ENABLED is "true"; while closed, only ARENA_TEST_WALLETS can see it and buy. It also needs
// SHOP_RECEIVER_WALLET and prices in ARENA_OUTFIT_PRICES (JSON, KLV per rarity: c common, r rare, e epic, l legendary).
const OUTFIT_TIERS = ["c", "r", "e", "l"], OUTFIT_PREFIX = "skin:";
const OUTFIT_IDS = Object.keys(ARENA_HEROES).flatMap(h => OUTFIT_TIERS.map(q => h.toLowerCase() + "_" + q));
const outfitOk = id => typeof id === "string" && OUTFIT_IDS.includes(id), outfitTier = id => id.slice(-1);
function outfitConfig(env) {
  const pick = v => (typeof v === "string" ? v.trim() : "");
  const receiver = pick(env.SHOP_RECEIVER_WALLET);
  let prices = {};
  try { prices = env.ARENA_OUTFIT_PRICES ? JSON.parse(env.ARENA_OUTFIT_PRICES) : {}; } catch { prices = {}; }
  const units = {};
  for (const q of OUTFIT_TIERS) {
    const u = prices && typeof prices === "object" && prices[q] !== undefined ? parseKlvUnits(String(prices[q])) : null;
    if (u) units[q] = u;
  }
  const ready = !!decodeKleverAddress(receiver) && Object.keys(units).length > 0;
  const testWallets = pick(env.ARENA_TEST_WALLETS).split(",").map(w => w.trim()).filter(w => decodeKleverAddress(w));
  const enabled = env.ARENA_OUTFITS_ENABLED === "true" && ready;
  const testMode = !enabled && ready && testWallets.length > 0;
  const openFor = wallet => enabled || (testMode && !!wallet && testWallets.includes(wallet));
  return { enabled, testMode, openFor, receiver, units, api: (env.KLEVER_API || "https://api.mainnet.klever.org").replace(/\/+$/, "") };
}
async function outfitsOwned(db, wallet) {
  const rows = await db.prepare("SELECT DISTINCT product FROM shop_orders WHERE wallet = ? AND status = 'delivered' AND product LIKE 'skin:%'").bind(wallet).all();
  return (rows.results || []).map(r => String(r.product).slice(OUTFIT_PREFIX.length)).filter(outfitOk).sort();
}
function publicOutfitOrder(o, now) {
  const p = publicOrder(o, now);
  return { ...p, product: undefined, outfit: String(o.product).slice(OUTFIT_PREFIX.length) };
}
// What a player may see: prices only when open for them; what they own always (bought outfits stay).
async function outfitView(env, wallet) {
  const cfg = outfitConfig(env), open = cfg.openFor(wallet), prices = {};
  if (open) for (const q of Object.keys(cfg.units)) prices[q] = formatKlv(cfg.units[q]);
  return { enabled: open, testMode: open && !cfg.enabled, signedIn: !!wallet, owned: wallet ? await outfitsOwned(env.DB, wallet) : [], prices };
}
async function handleOutfitList(request, env) {
  const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
  return json(request, { ok: true, ...(await outfitView(env, session && session.walletAddress)) });
}

async function handleOutfitAction(request, env, action) {
  if (!env.PLAYER_SESSION_SECRET) return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  const cfg = outfitConfig(env);
  if (!cfg.enabled && !cfg.testMode) return json(request, { ok: false, error: "The outfit shop is not open yet." }, 503);
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: cfg.enabled ? "Sign in with Klever Wallet to buy." : "The outfit shop is not open yet." }, cfg.enabled ? 401 : 503);
  const wallet = session.walletAddress;
  if (!cfg.openFor(wallet)) return json(request, { ok: false, error: "The outfit shop is not open yet." }, 503);
  const limit = await checkChatRateLimit(env.DB, request, "action", 60);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);
  let body = {};
  const text = await request.text();
  if (text.length > 1024) return json(request, { ok: false, error: "Request too large." }, 413);
  if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
  const db = env.DB;
  const now = nowSeconds();

  if (action === "order") {
    const outfit = body.outfit;
    if (!outfitOk(outfit) || !cfg.units[outfitTier(outfit)]) {
      return json(request, { ok: false, error: "This outfit is not for sale." }, 400);
    }
    if (wallet === cfg.receiver) return json(request, { ok: false, error: "The shop wallet cannot buy from the shop." }, 409);
    const product = OUTFIT_PREFIX + outfit;
    if ((await outfitsOwned(db, wallet)).includes(outfit)) return json(request, { ok: false, error: "You already own this outfit." }, 409);
    // One open order per outfit: asking again returns the same order (same price, same reference).
    const open = await db.prepare("SELECT * FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1")
      .bind(wallet, product, now).first();
    if (open) return json(request, { ok: true, result: { order: publicOutfitOrder(open, now), reused: true } });
    const id = randomId();
    const results = await runGuardedBatch(db, [
      guardStatement(db, "(SELECT COUNT(*) FROM shop_orders WHERE wallet = ? AND status = 'pending' AND expires_at > ?) < ?", wallet, now, SHOP_MAX_PENDING_ORDERS),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'pending' AND expires_at > ?)", wallet, product, now),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'delivered')", wallet, product),
      db.prepare("INSERT INTO shop_orders (id, wallet, product, price_units, receiver, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(id, wallet, product, cfg.units[outfitTier(outfit)], cfg.receiver, now, now + SHOP_ORDER_SECONDS)
    ]);
    if (!results) return json(request, { ok: false, error: "Finish or wait for your other orders first." }, 409);
    const order = await db.prepare("SELECT * FROM shop_orders WHERE id = ?").bind(id).first();
    return json(request, { ok: true, result: { order: publicOutfitOrder(order, now) } });
  }

  if (action === "confirm") {
    const orderId = typeof body.orderId === "string" ? body.orderId : "";
    const txHash = typeof body.txHash === "string" ? body.txHash.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{24}$/.test(orderId) || !KLV_TX_HASH.test(txHash)) return json(request, { ok: false, error: "Invalid payment details." }, 400);
    const order = await db.prepare("SELECT * FROM shop_orders WHERE id = ?").bind(orderId).first();
    if (!order || order.wallet !== wallet || !String(order.product).startsWith(OUTFIT_PREFIX)) return json(request, { ok: false, error: "Unknown order." }, 404);
    const outfit = String(order.product).slice(OUTFIT_PREFIX.length);
    if (order.status === "delivered") {
      if (order.tx_hash === txHash) return json(request, { ok: true, result: { orderId, outfit, alreadyDelivered: true }, owned: await outfitsOwned(db, wallet) });
      return json(request, { ok: false, error: "This order was already paid with another transaction." }, 409);
    }
    if (order.status === "refund_needed") {
      return json(request, { ok: false, error: "You already owned this outfit when this payment arrived. It is recorded for a refund." }, 409);
    }
    // Another request may have just delivered this very order with this payment: answer as delivered.
    const usedNow = async () => {
      const cur = await db.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").bind(orderId).first();
      if (cur && cur.status === "delivered" && cur.tx_hash === txHash) return json(request, { ok: true, result: { orderId, outfit, alreadyDelivered: true }, owned: await outfitsOwned(db, wallet) });
      if (cur && cur.status === "refund_needed" && cur.tx_hash === txHash) return json(request, { ok: false, refundNeeded: true, error: "You already owned this outfit when this payment arrived. It is recorded for a refund." }, 409);
      return json(request, { ok: false, error: "This payment was already used." }, 409);
    };
    if (await paymentHashUsed(db, txHash)) return await usedNow();
    let lookup;
    try { lookup = await fetchKleverTransaction(cfg, txHash); }
    catch { return json(request, { ok: false, pending: true, error: "Could not reach the Klever network. Trying again…" }, 202); }
    if (!lookup.found) return json(request, { ok: false, pending: true, error: "Waiting for the blockchain to confirm the payment…" }, 202);
    const problem = checkShopPayment(lookup.tx, order);
    if (problem) return json(request, { ok: false, error: problem }, 409);

    const markUsed = db.prepare("INSERT INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'outfit', ?, ?)").bind(txHash, orderId, wallet);
    const notUsed = [
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM used_payments WHERE tx_hash = ?)", txHash),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM klv_payments WHERE tx_hash = ?)", txHash)
    ];
    // A valid payment is honoured even if the order expired meanwhile: the player paid for it.
    const delivered = await runGuardedBatch(db, [
      guardStatement(db, "EXISTS (SELECT 1 FROM shop_orders WHERE id = ? AND wallet = ? AND status = 'pending')", orderId, wallet),
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM shop_orders WHERE wallet = ? AND product = ? AND status = 'delivered')", wallet, order.product),
      ...notUsed,
      db.prepare("UPDATE shop_orders SET status = 'delivered', tx_hash = ?, delivered_at = CURRENT_TIMESTAMP WHERE id = ?").bind(txHash, orderId),
      markUsed
    ]);
    if (delivered) return json(request, { ok: true, result: { orderId, outfit, txHash }, owned: await outfitsOwned(db, wallet) });

    const again = await db.prepare("SELECT status, tx_hash FROM shop_orders WHERE id = ?").bind(orderId).first();
    if (again && again.status === "delivered") {
      if (again.tx_hash === txHash) return json(request, { ok: true, result: { orderId, outfit, alreadyDelivered: true }, owned: await outfitsOwned(db, wallet) });
      return json(request, { ok: false, error: "This order was already paid with another transaction." }, 409);
    }
    if (await paymentHashUsed(db, txHash)) return await usedNow();
    // The outfit was already owned (paid through an older order): keep the payment on record for a refund.
    const refund = await runGuardedBatch(db, [
      guardStatement(db, "EXISTS (SELECT 1 FROM shop_orders WHERE id = ? AND wallet = ? AND status = 'pending')", orderId, wallet),
      ...notUsed,
      db.prepare("UPDATE shop_orders SET status = 'refund_needed', tx_hash = ? WHERE id = ?").bind(txHash, orderId),
      markUsed
    ]);
    if (refund) return json(request, { ok: false, refundNeeded: true, error: "You already owned this outfit when this payment arrived. It is recorded for a refund." }, 409);
    if (await paymentHashUsed(db, txHash)) return await usedNow();
    return json(request, { ok: false, error: "The shop is busy. Please try again." }, 409);
  }
  return json(request, { ok: false, error: "Unknown action." }, 404);
}

// ---- SAVO MINERS: automatic mining cycles (Stage 1) -------------------------------------------------
// START MINING records the start time with the SERVER's clock. After MINING_CYCLE_SECONDS (30 minutes)
// production stops; COLLECT adds the materials to the progress, once. One running cycle per wallet
// (unique index), nothing accumulates past one cycle, and cycles give no XP, points or rewards: only
// materials. The yield is decided when the cycle starts (so collecting late or twice changes nothing)
// and uses the pickaxe level of that moment.
//
// OFF unless MINING_CYCLES_ENABLED is "true" (or MINING_CYCLES_TEST_WALLETS lists test wallets) and
// the table of migration 0005 exists.
function cycleInt(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : def;
}
function cycleConfig(env) {
  const testWallets = (typeof env.MINING_CYCLES_TEST_WALLETS === "string" ? env.MINING_CYCLES_TEST_WALLETS : "")
    .split(",").map(w => w.trim()).filter(w => decodeKleverAddress(w));
  const enabled = env.MINING_CYCLES_ENABLED === "true";
  const testMode = !enabled && testWallets.length > 0;
  return {
    enabled, testMode, active: enabled || testMode,
    openFor: wallet => enabled || (testMode && !!wallet && testWallets.includes(wallet)),
    seconds: cycleInt(env, "MINING_CYCLE_SECONDS", 30 * 60, 60, 24 * 3600),
    // How many normal mining rolls one cycle is worth (decided at start, with the pickaxe of that moment).
    rolls: cycleInt(env, "MINING_CYCLE_ROLLS", 20, 1, 500)
  };
}
async function cycleTableReady(db) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'mining_cycles'").first();
  return !!row && Number(row.n) === 1;
}
function cycleYield(pickaxe, rolls, withSpecial = false) {
  const total = { stone: 0, copper: 0, iron: 0, crystal: 0 };
  if (withSpecial) for (const k of SPECIAL_MATERIALS) total[k] = 0;
  for (let i = 0; i < rolls; i++) {
    const d = rollMiningDrops(pickaxe);
    for (const k of ["stone", "copper", "iron", "crystal"]) total[k] += d[k];
    if (withSpecial) { const x = rollSpecialDrops(pickaxe); for (const k of SPECIAL_MATERIALS) total[k] += x[k]; }
  }
  return total;
}
function publicCycle(c, now) {
  if (!c) return null;
  return { id: c.id, startedAt: c.started_at, endsAt: c.ends_at, secondsLeft: Math.max(0, c.ends_at - now), ready: now >= c.ends_at, pickaxe: c.pickaxe };
}

async function handleMiningCycle(request, env, action) {
  const cfg = cycleConfig(env);
  if (!env.PLAYER_SESSION_SECRET || !cfg.active) return json(request, { ok: true, enabled: false });
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);
  const wallet = session.walletAddress;
  if (!cfg.openFor(wallet) || !(await cycleTableReady(env.DB))) {
    return action === "status" ? json(request, { ok: true, enabled: false }) : json(request, { ok: false, error: "Mining cycles are not open yet." }, 503);
  }
  const db = env.DB;
  const now = nowSeconds();
  const running = () => db.prepare("SELECT * FROM mining_cycles WHERE wallet = ? AND status = 'running'").bind(wallet).first();
  const base = { enabled: true, testMode: cfg.testMode, seconds: cfg.seconds, now };

  if (action === "status") {
    return json(request, { ok: true, ...base, cycle: publicCycle(await running(), now) });
  }
  const limit = await checkChatRateLimit(db, request, "cycle", 30);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);
  const mine = await readProgressRow(db, wallet);
  if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);

  if (action === "start") {
    const current = await running();
    if (current) return json(request, { ok: false, error: current.ends_at <= now ? "Collect your materials first." : "Your miners are already working.", cycle: publicCycle(current, now) }, 409);
    const id = randomId();
    const pickaxe = mine.progress.miners.pickaxe;
    try {
      await db.prepare("INSERT INTO mining_cycles (id, wallet, started_at, ends_at, pickaxe, yield_json, status) VALUES (?, ?, ?, ?, ?, ?, 'running')")
        .bind(id, wallet, now, now + cfg.seconds, pickaxe, JSON.stringify(cycleYield(pickaxe, cfg.rolls, materialsConfig(env).openFor(wallet)))).run();
    } catch (error) {
      if (!/UNIQUE constraint failed/i.test(String(error && (error.message || error)))) throw error;
      const other = await running(); // a start from another tab won the race
      return json(request, { ok: false, error: "Your miners are already working.", cycle: publicCycle(other, now) }, 409);
    }
    return json(request, { ok: true, ...base, cycle: publicCycle(await running(), now), version: mine.version, progress: mine.progress });
  }

  if (action === "collect") {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await running();
      if (!current) {
        const last = await db.prepare("SELECT * FROM mining_cycles WHERE wallet = ? ORDER BY started_at DESC LIMIT 1").bind(wallet).first();
        const again = await readProgressRow(db, wallet);
        if (last && last.status === "collected" && now - (last.collected_at || 0) < 120) {
          return json(request, { ok: true, ...base, alreadyCollected: true, collected: JSON.parse(last.yield_json), cycle: null, version: again && again.version, progress: again && again.progress });
        }
        return json(request, { ok: false, error: "Start mining first." }, 409);
      }
      if (current.ends_at > now) return json(request, { ok: false, error: "Your miners are still working.", cycle: publicCycle(current, now) }, 409);
      const got = JSON.parse(current.yield_json);
      const mineNow = attempt === 0 ? mine : await readProgressRow(db, wallet);
      const progress = mineNow.progress;
      progress.miners.stone += got.stone;
      progress.miners.copper += got.copper;
      progress.miners.iron += got.iron;
      addCrystalsTo(progress, got.crystal);
      for (const k of SPECIAL_MATERIALS) if (Number.isSafeInteger(got[k]) && got[k] > 0) progress.miners[k] += got[k];
      progress.miningStats.total += got.stone + got.copper + got.iron + got.crystal;
      const results = await runGuardedBatch(db, [
        guardStatement(db, "EXISTS (SELECT 1 FROM mining_cycles WHERE id = ? AND wallet = ? AND status = 'running' AND ends_at <= ?)", current.id, wallet, now),
        guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mineNow.version),
        db.prepare("UPDATE mining_cycles SET status = 'collected', collected_at = ? WHERE id = ? AND status = 'running'").bind(now, current.id),
        updateProgressStatement(db, wallet, progress)
      ]);
      if (results) return json(request, { ok: true, ...base, collected: got, cycle: null, version: mineNow.version + 1, progress });
    }
    return json(request, { ok: false, error: "The mine is busy. Please try again." }, 409);
  }
  return json(request, { ok: false, error: "Unknown action." }, 404);
}

// ---- Stage 2: mining XP, daily mining limit and daily missions -----------------------------------
// Mining XP (+1 XP every STAGE2_XP_EVERY active mining actions, up to STAGE2_XP_DAILY_CAP a day) and
// daily missions are OFF unless DAILY_MISSIONS_ENABLED is "true" (or DAILY_MISSIONS_TEST_WALLETS lists
// test wallets). ACTIVE_MINING_DAILY_LIMIT (unset = no limit) caps active mining actions per UTC day.
// Missions pay GAME rewards only (crystals, stone, chests): no SAVO, KLV or weekly points.
function stage2Config(env) {
  const testWallets = (typeof env.DAILY_MISSIONS_TEST_WALLETS === "string" ? env.DAILY_MISSIONS_TEST_WALLETS : "")
    .split(",").map(w => w.trim()).filter(w => decodeKleverAddress(w));
  const enabled = env.DAILY_MISSIONS_ENABLED === "true";
  const testMode = !enabled && testWallets.length > 0;
  return {
    enabled, testMode, active: enabled || testMode,
    openFor: wallet => enabled || (testMode && !!wallet && testWallets.includes(wallet)),
    // Active mining actions per wallet per UTC day, counted by the server (default 500).
    dailyLimit: cycleInt(env, "ACTIVE_MINING_DAILY_LIMIT", 500, 1, 100000),
    xpEvery: cycleInt(env, "STAGE2_XP_EVERY", 10, 1, 1000),
    xpDailyCap: cycleInt(env, "STAGE2_XP_DAILY_CAP", 50, 0, 1000)
  };
}
// Daily missions, defined by the server. `needs` hides a mission while its feature is off for the player.
const DAILY_MISSIONS = [
  { key: "mine_20", title: "Mine 20 times", target: 20, counter: "mine", reward: { crystal: 5 } },
  { key: "mine_100", title: "Mine 100 times", target: 100, counter: "mine", reward: { chest_common: 1 } },
  { key: "cycle_1", title: "Collect a mining cycle", target: 1, counter: "cycle", needs: "cycles", reward: { stone: 25 } },
  { key: "wheel_1", title: "Spin the Lucky Wheel", target: 1, counter: "wheel", needs: "wheel", reward: { crystal: 5 } }
];
function missionRewardLabel(r) {
  const parts = [];
  if (r.crystal) parts.push(r.crystal + " crystals");
  if (r.stone) parts.push(r.stone + " stone");
  if (r.chest_common) parts.push(r.chest_common + " common chest");
  return parts.join(", ");
}
async function tableExists(db, name) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?").bind(name).first();
  return !!row && Number(row.n) === 1;
}
// Today's progress of every mission visible to this wallet. Counted by the server only.
async function dailyMissionState(env, wallet, progress, day) {
  const db = env.DB;
  const dayStart = Math.floor(Date.parse(day + "T00:00:00Z") / 1000);
  const cyclesOn = cycleConfig(env).openFor(wallet) && await tableExists(db, "mining_cycles");
  const wheelOn = typeof wheelConfig === "function" && wheelConfig(env).openFor(wallet) && await tableExists(db, "wheel_spins");
  const counts = {
    mine: progress.daily.day === day ? progress.daily.mineActions : 0,
    cycle: cyclesOn ? Number((await db.prepare("SELECT COUNT(*) AS n FROM mining_cycles WHERE wallet = ? AND status = 'collected' AND collected_at >= ?").bind(wallet, dayStart).first()).n) : 0,
    wheel: wheelOn ? Number((await db.prepare("SELECT COUNT(*) AS n FROM wheel_spins WHERE wallet = ? AND day = ?").bind(wallet, day).first()).n) : 0
  };
  const claimed = new Set(((await db.prepare("SELECT mission_key FROM daily_mission_claims WHERE wallet = ? AND day = ?").bind(wallet, day).all()).results || []).map(r => r.mission_key));
  return DAILY_MISSIONS
    .filter(m => !m.needs || (m.needs === "cycles" && cyclesOn) || (m.needs === "wheel" && wheelOn))
    .map(m => {
      const value = Math.min(m.target, counts[m.counter]);
      return { key: m.key, title: m.title, target: m.target, progress: value, done: value >= m.target, claimed: claimed.has(m.key), reward: m.reward, rewardLabel: missionRewardLabel(m.reward) };
    });
}

async function handleDailyMissions(request, env, action) {
  const cfg = stage2Config(env);
  if (!env.PLAYER_SESSION_SECRET || !cfg.active) return json(request, { ok: true, enabled: false });
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);
  const wallet = session.walletAddress;
  if (!cfg.openFor(wallet) || !(await tableExists(env.DB, "daily_mission_claims"))) {
    return action === "list" ? json(request, { ok: true, enabled: false }) : json(request, { ok: false, error: "Daily missions are not open yet." }, 503);
  }
  const db = env.DB;
  const now = nowSeconds();
  const day = utcDay(now * 1000);
  const resetsAt = Math.floor(Date.parse(day + "T00:00:00Z") / 1000) + 86400;
  const mining = (p) => ({ actionsToday: p.daily.day === day ? p.daily.mineActions : 0, limit: cfg.dailyLimit || null, xpToday: p.daily.day === day ? p.daily.mineXp : 0, xpCap: cfg.xpDailyCap, xpEvery: cfg.xpEvery });

  if (action === "list") {
    const mine = await readProgressRow(db, wallet);
    if (!mine) return json(request, { ok: true, enabled: true, synced: false, day, resetsAt, missions: [] });
    return json(request, { ok: true, enabled: true, testMode: cfg.testMode, synced: true, day, resetsAt, missions: await dailyMissionState(env, wallet, mine.progress, day), mining: mining(mine.progress) });
  }

  if (action === "claim") {
    const limit = await checkChatRateLimit(db, request, "action", 60);
    if (!limit.allowed) return json(request, { ok: false, error: "Too many actions. Wait a moment." }, 429);
    let body = {};
    const text = await request.text();
    if (text.length > 256) return json(request, { ok: false, error: "Request too large." }, 413);
    if (text) { try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); } }
    const key = typeof body.mission === "string" ? body.mission : "";
    for (let attempt = 0; attempt < 3; attempt++) {
      const mine = await readProgressRow(db, wallet);
      if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);
      const state = (await dailyMissionState(env, wallet, mine.progress, day)).find(m => m.key === key);
      if (!state) return json(request, { ok: false, error: "Unknown mission." }, 404);
      if (state.claimed) return json(request, { ok: false, alreadyClaimed: true, error: "You already claimed this mission today." }, 409);
      if (!state.done) return json(request, { ok: false, error: "This mission is not complete yet." }, 409);
      const progress = mine.progress;
      applyMissionReward(progress, state.reward);
      let results = null;
      try {
        results = await runGuardedBatch(db, [
          guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version),
          db.prepare("INSERT INTO daily_mission_claims (wallet, day, mission_key, reward_json, claimed_at) VALUES (?, ?, ?, ?, ?)").bind(wallet, day, key, JSON.stringify(state.reward), now),
          updateProgressStatement(db, wallet, progress)
        ]);
      } catch (error) {
        if (!/UNIQUE constraint failed|PRIMARY KEY/i.test(String(error && (error.message || error)))) throw error;
        return json(request, { ok: false, alreadyClaimed: true, error: "You already claimed this mission today." }, 409);
      }
      if (results) return json(request, { ok: true, result: { mission: key, reward: state.reward, rewardLabel: state.rewardLabel }, version: mine.version + 1, progress });
    }
    return json(request, { ok: false, error: "Busy. Please try again." }, 409);
  }
  return json(request, { ok: false, error: "Unknown action." }, 404);
}
function applyMissionReward(progress, r) {
  if (r.crystal) addCrystalsTo(progress, r.crystal);
  if (r.stone) progress.miners.stone += r.stone;
  if (r.chest_common) progress.chests.common += r.chest_common;
}

// ---- Miner rankings (read only) ------------------------------------------------------------------
// Ranked by ACTIVE mining actions (miningStats.actions), which only the server raises and which
// pickaxes, the pickaxe bonus, cycles and purchases do not change: buying pickaxes can never buy a
// better position. Only short wallet tags are shown, never full addresses.
const RANK_LIMIT = 20;
async function handleMinerRankings(request, env) {
  const db = env.DB;
  const rows = (await db.prepare(
    "SELECT wallet_address AS wallet, CAST(json_extract(progress_json, '$.miningStats.actions') AS INTEGER) AS actions, " +
    "CAST(json_extract(progress_json, '$.level') AS INTEGER) AS level FROM player_progress " +
    "WHERE CAST(json_extract(progress_json, '$.miningStats.actions') AS INTEGER) > 0 " +
    "ORDER BY actions DESC, wallet ASC LIMIT ?"
  ).bind(RANK_LIMIT).all()).results || [];
  const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
  const viewer = session ? session.walletAddress : null;
  const out = {
    ok: true, by: "mining actions",
    top: rows.map((r, i) => ({ rank: i + 1, tag: walletTag(r.wallet), mine: !!viewer && r.wallet === viewer, actions: Number(r.actions) || 0, level: Math.max(1, Number(r.level) || 1) }))
  };
  if (viewer) {
    const me = await db.prepare(
      "SELECT CAST(json_extract(progress_json, '$.miningStats.actions') AS INTEGER) AS actions FROM player_progress WHERE wallet_address = ?"
    ).bind(viewer).first();
    const actions = me ? Number(me.actions) || 0 : 0;
    const ahead = actions > 0 ? (await db.prepare(
      "SELECT COUNT(*) AS n FROM player_progress WHERE CAST(json_extract(progress_json, '$.miningStats.actions') AS INTEGER) > ? " +
      "OR (CAST(json_extract(progress_json, '$.miningStats.actions') AS INTEGER) = ? AND wallet_address < ?)"
    ).bind(actions, actions, viewer).first()).n : null;
    out.me = { tag: walletTag(viewer), actions, rank: actions > 0 ? Number(ahead) + 1 : null };
  }
  return json(request, out);
}

// ---- Pixel Arena weekly ranking (read only) ---- Ties: whoever reached the points first goes ahead.
async function handleArenaRanking(request, env) {
  const db = env.DB, now = Date.now(), week = arenaWeek(now);
  const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
  const viewer = session ? session.walletAddress : null;
  if (!arenaRankingOpenFor(env, viewer)) return json(request, { ok: true, open: false });
  const P = "CAST(json_extract(progress_json, '$.arena.points') AS INTEGER)", T = "CAST(json_extract(progress_json, '$.arena.pointsAt') AS INTEGER)";
  const HERE = "json_extract(progress_json, '$.arena.week') = ? AND " + P + " > 0";
  const rows = (await db.prepare(
    "SELECT wallet_address AS wallet, " + P + " AS points, CAST(json_extract(progress_json, '$.level') AS INTEGER) AS level FROM player_progress " +
    "WHERE " + HERE + " ORDER BY " + P + " DESC, " + T + " ASC, wallet_address ASC LIMIT ?"
  ).bind(week, RANK_LIMIT).all()).results || [];
  const out = {
    ok: true, open: true, week, endsAt: Date.parse(week + "T00:00:00Z") + 7 * 86400000,
    top: rows.map((r, i) => ({ rank: i + 1, tag: walletTag(r.wallet), mine: !!viewer && r.wallet === viewer, points: Number(r.points) || 0, level: Math.max(1, Number(r.level) || 1) }))
  };
  if (viewer) {
    const me = await db.prepare("SELECT " + P + " AS points, " + T + " AS at FROM player_progress WHERE wallet_address = ? AND " + HERE).bind(viewer, week).first();
    const ahead = me ? (await db.prepare(
      "SELECT COUNT(*) AS n FROM player_progress WHERE " + HERE + " AND (" + P + " > ? OR (" + P + " = ? AND (" + T + " < ? OR (" + T + " = ? AND wallet_address < ?))))"
    ).bind(week, me.points, me.points, me.at, me.at, viewer).first()).n : 0;
    out.me = { tag: walletTag(viewer), points: me ? Number(me.points) : 0, rank: me ? Number(ahead) + 1 : null };
  }
  return json(request, out);
}

// ---- KLV Cup table (read only) ----
// Full wallets are shown only to the owner (ARENA_CUP_ADMIN_WALLETS, else ARENA_TEST_WALLETS), to review the winners.
async function cupTable(env, week, limit, prizes) {
  const team = cupAdmins(env);   // the team can play, but never takes a prize
  const C = f => "CASE WHEN json_extract(progress_json, '$.arena.cup.week') = ?1 THEN json_extract(progress_json, '$.arena.cup." + f + "') " +
    "WHEN json_extract(progress_json, '$.arena.cup.prev.week') = ?1 THEN json_extract(progress_json, '$.arena.cup.prev." + f + "') END";
  const rows = (await env.DB.prepare("SELECT * FROM (SELECT wallet_address AS wallet, " + C("points") + " AS points, " + C("days") + " AS days, " + C("at") + " AS at, " +
    "json_extract(progress_json, '$.level') AS level FROM player_progress) WHERE points > 0 ORDER BY points DESC, at ASC, wallet ASC LIMIT ?2").bind(week, limit).all()).results || [];
  let next = 0;
  return rows.map((r, i) => {
    const days = Number(r.days) || 0, level = Math.max(1, Number(r.level) || 1), eligible = days >= CUP_MIN_DAYS && level >= CUP_MIN_LEVEL && !team.includes(r.wallet);
    return { rank: i + 1, wallet: r.wallet, points: Number(r.points), days, level, eligible, team: team.includes(r.wallet), prize: eligible && next < prizes.length ? prizes[next++] : 0 };
  });
}
async function handleCupRanking(request, env) {
  const now = Date.now(), week = arenaWeek(now);
  const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
  const viewer = session ? session.walletAddress : null;
  if (!arenaCupOpenFor(env, viewer)) return json(request, { ok: true, open: false });
  const prize = await cupPool(env, week), rows = await cupTable(env, week, 1000, prize.prizes), mine = r => !!viewer && r.wallet === viewer;
  const support = supportersOpenFor(env, viewer) ? await cupSupporters(env, week) : null, badge = w => { const s = support && support.find(x => x.wallet === w); return s ? { supporter: s.top ? "top" : "yes" } : {}; };
  const out = { ok: true, open: true, week, endsAt: Date.parse(week + "T00:00:00Z") + 7 * 86400000, ...prize,
    nextTotal: (await cupPool(env, utcDay(Date.parse(week + "T00:00:00Z") + 7 * 86400000))).pool.total, hero: cupHero(utcDay(now)), tomorrow: cupHero(utcDay(now + 86400000)), minDays: CUP_MIN_DAYS, minLevel: CUP_MIN_LEVEL,
    top: rows.slice(0, RANK_LIMIT).map(r => ({ rank: r.rank, tag: walletTag(r.wallet), mine: mine(r), team: r.team, points: r.points, prize: r.prize, ...badge(r.wallet) })) };
  if (support) out.supporters = { chests: Object.fromEntries(SUPPORT_CHESTS), top: support.slice(0, 5).map(s => ({ tag: walletTag(s.wallet), mine: mine(s), added: s.added, team: s.team, top: !!s.top })) };
  if (viewer) {
    const row = await readProgressRow(env.DB, viewer), at = rows.find(mine);
    const cup = row ? sanitizeArena(row.progress && row.progress.arena).cup : sanitizeCup(null), run = cup.run && cup.run.day === utcDay(now) ? cup.run : null;
    const over = !!run && cupRunOver(run);
    out.me = { rank: at ? at.rank : null, points: cup.week === week ? cup.points : 0, days: cup.week === week ? cup.days : 0, level: row ? Math.max(1, Number(row.progress.level) || 1) : 1,
      today: run ? { hero: run.hero, rival: over ? 0 : run.over === "win" ? run.rival + 1 : run.rival, points: run.points, best: run.best, run: over ? run.n + 1 : run.n, over } : null };
    if (support) { const s = support.find(mine); out.me.support = { added: s ? s.added : 0, chests: await supporterChests(env, viewer, (row ? sanitizeArena(row.progress && row.progress.arena) : sanitizeArena(null)).supporter) }; }
    if (cupAdmins(env).includes(viewer)) {
      const last = arenaWeek(now - 7 * 86400000), lastPrize = await cupPool(env, last), review = [];
      for (const r of await cupTable(env, last, 20, lastPrize.prizes)) {
        let sameNetwork = 0;
        try {
          sameNetwork = Number((await env.DB.prepare("SELECT COUNT(DISTINCT b.wallet) AS n FROM risk_events a JOIN risk_events b ON a.ip_hash = b.ip_hash AND b.wallet <> a.wallet WHERE a.wallet = ?").bind(r.wallet).first()).n) || 0;
        } catch {}
        const p = await readProgressRow(env.DB, r.wallet), c = p ? sanitizeArena(p.progress && p.progress.arena).cup : sanitizeCup(null), k = c.week === last ? c : c.prev && c.prev.week === last ? c.prev : sanitizeCupWeek(null);
        const signs = [];
        if (k.dayRuns >= CUP_SIGNS.runs) signs.push(k.dayRuns + " runs in one day");
        if (k.dayHours >= CUP_SIGNS.hours) signs.push("played in " + k.dayHours + " different hours of one day");
        if (k.turns >= CUP_SIGNS.quickTurns && k.quick / k.turns >= CUP_SIGNS.quickShare) signs.push(Math.round(100 * k.quick / k.turns) + "% of turns at robot speed");
        if (sameNetwork) signs.push(sameNetwork + " more wallets on the same network");
        review.push({ ...r, sameNetwork, runs: k.runs, signs });
      }
      out.review = { week: last, total: lastPrize.pool.total, rows: review };
    }
  }
  return json(request, out);
}

async function handlePlayerProgress(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);
  const wallet = session.walletAddress;

  const row = await env.DB.prepare(
    "SELECT progress_json, version, updated_at FROM player_progress WHERE wallet_address = ?"
  ).bind(wallet).first();

  if (request.method === "GET") {
    if (!row) return json(request, { ok: true, progress: null, version: 0 });
    let progress = null;
    try { progress = JSON.parse(row.progress_json); } catch {}
    return json(request, { ok: true, progress, version: row.version, updated_at: row.updated_at });
  }

  const text = await request.text();
  if (text.length > PROGRESS_MAX_BYTES) return json(request, { ok: false, error: "Request too large." }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); }
  const progress = sanitizeProgress(body && body.progress);
  if (!progress) return json(request, { ok: false, error: "Invalid progress data." }, 400);

  if (row) {
    let previous = null;
    try { previous = sanitizeProgress(JSON.parse(row.progress_json)); } catch {}
    enforceServerAuthority(progress, previous);
  } else {
    capInitialProgress(progress);
  }

  const currentVersion = row ? row.version : 0;
  if (Number(body.baseVersion) !== currentVersion) {
    let serverProgress = null;
    try { serverProgress = row ? JSON.parse(row.progress_json) : null; } catch {}
    return json(request, { ok: false, error: "Version conflict.", version: currentVersion, progress: serverProgress }, 409);
  }

  const payload = JSON.stringify(progress);
  // Success is decided by the write itself: exactly one row must change. Re-reading the version
  // afterwards is not enough, because a concurrent request can write the same version number
  // (for example two first uploads: the second INSERT changes nothing but would still see version 1).
  const result = row
    ? await env.DB.prepare(
        "UPDATE player_progress SET progress_json = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE wallet_address = ? AND version = ?"
      ).bind(payload, wallet, currentVersion).run()
    : await env.DB.prepare(
        "INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1) ON CONFLICT(wallet_address) DO NOTHING"
      ).bind(wallet, payload).run();
  if (!result || !result.meta || result.meta.changes !== 1) {
    const current = await env.DB.prepare(
      "SELECT progress_json, version FROM player_progress WHERE wallet_address = ?"
    ).bind(wallet).first();
    let serverProgress = null;
    try { serverProgress = current ? JSON.parse(current.progress_json) : null; } catch {}
    return json(request, { ok: false, error: "Version conflict.", version: current ? current.version : 0, progress: serverProgress }, 409);
  }
  // A new wallet: logged with the network hash, so many new wallets from one network show up.
  if (!row) await logRisk(env, request, wallet, "new_wallet", "");
  return json(request, { ok: true, version: currentVersion + 1 });
}

async function handlePlayerProfile(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);

  const wallet = session.walletAddress;
  await env.DB.prepare(
    "INSERT INTO players (wallet_address, username) VALUES (?, ?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet, "Player-" + wallet.slice(-6).toUpperCase()).run();
  await env.DB.prepare(
    "INSERT INTO player_inventory (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet).run();

  if (request.method === "GET") {
    const profile = await env.DB.prepare(
      "SELECT username AS display_name, 'Zarion' AS selected_hero, level, experience AS xp, 0 AS wins, created_at, created_at AS updated_at FROM players WHERE wallet_address = ?"
    ).bind(wallet).first();
    const inventory = await env.DB.prepare(
      "SELECT crystals, potions, materials, hero_shards, relics, common_chests, rare_chests, epic_chests, legendary_chests FROM player_inventory WHERE wallet_address = ?"
    ).bind(wallet).first();
    return json(request, { ok: true, profile, inventory });
  }

  if (request.method === "PATCH") {
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > 2048) return json(request, { ok: false, error: "Request too large." }, 413);
    let body;
    try { body = await request.json(); }
    catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); }

    const keys = Object.keys(body || {});
    if (!keys.length || keys.some(key => !["displayName", "selectedHero"].includes(key))) {
      return json(request, { ok: false, error: "Only displayName and selectedHero can be updated." }, 400);
    }

    if (Object.prototype.hasOwnProperty.call(body, "displayName")) {
      const displayName = String(body.displayName).trim().replace(/[<>]/g, "");
      if (displayName.length < 2 || displayName.length > 24) {
        return json(request, { ok: false, error: "Player name must be 2–24 characters." }, 400);
      }
      await env.DB.prepare(
        "UPDATE players SET username = ? WHERE wallet_address = ?"
      ).bind(displayName, wallet).run();
    }

    if (Object.prototype.hasOwnProperty.call(body, "selectedHero")) {
      if (!ALLOWED_HEROES.has(body.selectedHero)) {
        return json(request, { ok: false, error: "Unknown hero." }, 400);
      }
      return json(request, {
        ok: false,
        error: "Hero selection cannot be saved with the current production database schema."
      }, 409);
    }

    const profile = await env.DB.prepare(
      "SELECT username AS display_name, 'Zarion' AS selected_hero, level, experience AS xp, 0 AS wins, created_at, created_at AS updated_at FROM players WHERE wallet_address = ?"
    ).bind(wallet).first();
    return json(request, { ok: true, profile });
  }

  return json(request, { ok: false, error: "Method not allowed." }, 405);
}

// ---- SAVO Lucky Wheel ----------------------------------------------------------------------------
// One free spin per wallet per UTC day (and at most one per 24 hours). The server alone decides the
// prize. Game prizes go straight into the progress; SAVO, KLV and NFT prizes become a payout that the
// payout runner pays automatically through the separate reward signer (see signer/index.js), which
// holds the key of the dedicated rewards wallet. This Worker never holds any private key.
//
// OFF unless WHEEL_ENABLED is "true" (or WHEEL_TEST_WALLETS lists test wallets), and the tables of
// migration 0004 exist. Payouts are OFF unless WHEEL_PAYOUTS_ENABLED is "true" AND the signer binding,
// its shared secret and WHEEL_REWARDS_WALLET are configured. Until then prizes wait as "queued".
const WHEEL_SAVO_ASSET = "SAVO-3EX7";
const WHEEL_SAVO_UNITS = 1000; // SAVO has 3 decimals
const WHEEL_COOLDOWN_SECONDS = 24 * 60 * 60;
// The wheel, in order. Weights are relative chances. A KLV or NFT slice is shown only when that prize
// type is configured (and, for NFTs, when a verified NFT is available); the published odds are always
// computed from the slices actually shown, exactly as the server draws them.
const WHEEL_PRIZES = [
  { key: "crystals_5", label: "5 crystals", weight: 20, kind: "game", give: { crystal: 5 } },
  { key: "savo_10", label: "10 SAVO", weight: 18, kind: "savo", units: 10 * WHEEL_SAVO_UNITS, fallback: { crystal: 5 } },
  { key: "chest_common", label: "Common chest", weight: 14, kind: "game", give: { chest_common: 1 } },
  { key: "stone_25", label: "25 stone", weight: 16, kind: "game", give: { stone: 25 } },
  { key: "savo_25", label: "25 SAVO", weight: 10, kind: "savo", units: 25 * WHEEL_SAVO_UNITS, fallback: { crystal: 10 } },
  { key: "klv", label: "KLV", weight: 4, kind: "klv", fallback: { crystal: 10 } },
  { key: "pickaxes_3", label: "3 pickaxes", weight: 8, kind: "game", give: { pickaxeCount: 3 } },
  { key: "chest_rare", label: "Rare chest", weight: 6, kind: "game", give: { chest_rare: 1 } },
  { key: "nft", label: "NFT", weight: 2, kind: "nft", fallback: { crystal: 25 } },
  { key: "savo_100", label: "100 SAVO", weight: 2, kind: "savo", units: 100 * WHEEL_SAVO_UNITS, fallback: { crystal: 25 } }
];

function envInt(env, name, def, max) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? Math.min(n, max) : 0;
}
function wheelConfig(env) {
  const list = name => (typeof env[name] === "string" ? env[name] : "").split(",").map(s => s.trim()).filter(Boolean);
  const testWallets = list("WHEEL_TEST_WALLETS").filter(w => decodeKleverAddress(w));
  const enabled = env.WHEEL_ENABLED === "true";
  const testMode = !enabled && testWallets.length > 0;
  const rewardsWallet = typeof env.WHEEL_REWARDS_WALLET === "string" && decodeKleverAddress(env.WHEEL_REWARDS_WALLET.trim()) ? env.WHEEL_REWARDS_WALLET.trim() : "";
  const klvPrize = envInt(env, "WHEEL_KLV_PRIZE_UNITS", 0, 1000 * KLV_UNITS);
  const klvPool = envInt(env, "WHEEL_KLV_DAILY_POOL_UNITS", 0, 100000 * KLV_UNITS);
  const nftCollections = list("WHEEL_NFT_COLLECTIONS").filter(c => /^[A-Z0-9]{3,10}-[A-Z0-9]{4}$/.test(c));
  const nftDaily = envInt(env, "WHEEL_NFT_DAILY_LIMIT", 0, 100);
  return {
    enabled, testMode, active: enabled || testMode,
    openFor: wallet => enabled || (testMode && !!wallet && testWallets.includes(wallet)),
    rewardsWallet,
    payoutsEnabled: env.WHEEL_PAYOUTS_ENABLED === "true" && !!rewardsWallet && !!env.REWARD_SIGNER && typeof env.SIGNER_SHARED_SECRET === "string" && env.SIGNER_SHARED_SECRET.length >= 32,
    savoPool: envInt(env, "WHEEL_SAVO_DAILY_POOL_UNITS", 1000 * WHEEL_SAVO_UNITS, 10000 * WHEEL_SAVO_UNITS),
    klvPrize, klvPool, klvEnabled: klvPrize > 0 && klvPool >= klvPrize,
    nftCollections, nftDaily, nftEnabled: nftDaily > 0 && nftCollections.length > 0,
    // 0 is accepted only in test mode (only WHEEL_TEST_WALLETS can spin); once the wheel is open to
    // everyone a 0 falls back to the default, so a forgotten test setting cannot remove the protection.
    minMineActions: envInt(env, "WHEEL_MIN_MINE_ACTIONS", 50, 1000000) || (enabled ? 50 : 0),
    // Anti multi-wallet: on-chain prizes also need active mining on this many different UTC days.
    minMineDays: envInt(env, "WHEEL_MIN_MINE_DAYS", 3, 365) || (enabled ? 3 : 0),
    api: (env.KLEVER_API || "https://api.mainnet.klever.org").replace(/\/+$/, "")
  };
}
// SAVO, KLV and NFT prizes need real play: enough active mining actions AND active mining on enough
// different UTC days, so a bot cannot create a fresh wallet, mine for two minutes and drain the pool.
function onchainUnlocked(progress, cfg) {
  return !!progress && progress.miningStats.actions >= cfg.minMineActions && progress.miningStats.days >= cfg.minMineDays;
}
function nftCollectionOf(assetId) {
  const m = typeof assetId === "string" && assetId.match(/^([A-Z0-9]{3,10}-[A-Z0-9]{4})\/(\d{1,12})$/);
  return m && Number(m[2]) > 0 ? m[1] : null;
}
function formatUnits(units, decimals) {
  const d = 10 ** decimals, whole = Math.floor(units / d), frac = String(units % d).padStart(decimals, "0").replace(/0+$/, "");
  return frac ? whole + "." + frac : String(whole);
}
function rewardLabel(give) {
  const parts = [];
  if (give.crystal) parts.push(give.crystal + " crystals");
  if (give.stone) parts.push(give.stone + " stone");
  if (give.pickaxeCount) parts.push(give.pickaxeCount + " pickaxes");
  if (give.chest_common) parts.push(give.chest_common + " common chest");
  if (give.chest_rare) parts.push(give.chest_rare + " rare chest");
  return parts.join(", ");
}
function applyGameReward(progress, give) {
  if (give.crystal) addCrystalsTo(progress, give.crystal);
  if (give.stone) progress.miners.stone += give.stone;
  if (give.pickaxeCount) progress.miners.pickaxeCount += give.pickaxeCount;
  if (give.chest_common) progress.chests.common += give.chest_common;
  if (give.chest_rare) progress.chests.rare += give.chest_rare;
}

// What can be won right now (today's budgets and NFT stock). Read-only.
async function wheelAvailability(db, cfg, day) {
  const sums = (await db.prepare(
    "SELECT prize_kind, COALESCE(SUM(units), 0) AS units, COUNT(*) AS n FROM wheel_spins WHERE day = ? AND prize_kind IN ('savo', 'klv', 'nft') GROUP BY prize_kind"
  ).bind(day).all()).results || [];
  const used = { savo: 0, klv: 0, nft: 0 };
  for (const r of sums) used[r.prize_kind] = r.prize_kind === "nft" ? Number(r.n) : Number(r.units);
  let nftItems = [];
  if (cfg.nftEnabled) {
    nftItems = ((await db.prepare("SELECT asset_id, name, category FROM wheel_nft_items WHERE status = 'available' ORDER BY asset_id LIMIT 200").all()).results || [])
      .filter(i => cfg.nftCollections.includes(nftCollectionOf(i.asset_id)));
  }
  return { used, nftItems };
}
function wheelSlices(cfg, avail) {
  const slices = WHEEL_PRIZES.filter(p =>
    p.kind === "game" || p.kind === "savo" ||
    (p.kind === "klv" && cfg.klvEnabled) ||
    (p.kind === "nft" && cfg.nftEnabled && avail.nftItems.length > 0)
  ).map(p => p.kind === "klv" ? { ...p, units: cfg.klvPrize, label: formatKlv(cfg.klvPrize) + " KLV" } : p);
  const total = slices.reduce((a, p) => a + p.weight, 0);
  return slices.map(p => ({ ...p, chance: p.weight / total }));
}
function publicSlice(p) {
  return {
    key: p.key, label: p.label, kind: p.kind,
    chance: Math.round(p.chance * 10000) / 100,
    fallback: p.fallback ? rewardLabel(p.fallback) : null
  };
}
function explorerLink(hash) { return hash ? "https://kleverscan.org/transaction/" + hash : null; }
function publicSpin(s, payout) {
  let reward = {};
  try { reward = JSON.parse(s.reward_json || "{}"); } catch {}
  return {
    id: s.id, at: s.created_at, prize: s.prize_key, kind: s.prize_kind,
    label: reward.label || s.prize_key, note: s.note || null,
    payout: payout ? {
      status: payout.status === "paid" ? "paid" : payout.status === "review" ? "review" : "pending",
      asset: payout.asset_id, amount: payout.kind === "savo" ? formatUnits(payout.units, 3) : payout.kind === "klv" ? formatKlv(payout.units) : "1",
      txHash: payout.status === "paid" ? payout.tx_hash : null, explorer: payout.status === "paid" ? explorerLink(payout.tx_hash) : null
    } : null
  };
}
function randomUnit() { return randomFloat(); }
function drawSlice(slices) {
  let r = randomUnit() * slices.reduce((a, p) => a + p.weight, 0);
  for (const p of slices) { if (r < p.weight) return p; r -= p.weight; }
  return slices[slices.length - 1];
}
async function wheelTablesReady(db) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('wheel_spins', 'wheel_payouts', 'wheel_payout_txs', 'wheel_nft_items', 'wheel_state')").first();
  return !!row && Number(row.n) === 5;
}

async function handleWheelStatus(request, env) {
  const cfg = wheelConfig(env);
  if (!cfg.active) return json(request, { ok: true, open: false });
  const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
  const wallet = session ? session.walletAddress : null;
  if (!cfg.openFor(wallet) || !(await wheelTablesReady(env.DB))) return json(request, { ok: true, open: false });
  const now = nowSeconds(), day = utcDay(now * 1000);
  const avail = await wheelAvailability(env.DB, cfg, day);
  const pause = await wheelPauseState(env.DB, now);
  const out = {
    ok: true, open: true, testMode: cfg.testMode,
    slices: wheelSlices(cfg, avail).map(publicSlice),
    pools: {
      day,
      savo: { total: formatUnits(cfg.savoPool, 3), used: formatUnits(Math.min(avail.used.savo, cfg.savoPool), 3), left: formatUnits(Math.max(0, cfg.savoPool - avail.used.savo), 3) },
      klv: cfg.klvEnabled ? { total: formatKlv(cfg.klvPool), used: formatKlv(Math.min(avail.used.klv, cfg.klvPool)), left: formatKlv(Math.max(0, cfg.klvPool - avail.used.klv)) } : null,
      nft: cfg.nftEnabled ? { dailyLimit: cfg.nftDaily, wonToday: avail.used.nft, available: avail.nftItems.map(i => ({ name: i.name, category: i.category })) } : null
    },
    payouts: { automatic: cfg.payoutsEnabled, paused: !cfg.payoutsEnabled || pause.paused },
    rules: { cooldownHours: 24, minMineActions: cfg.minMineActions, minMineDays: cfg.minMineDays, onePerDay: true }
  };
  if (wallet) {
    const mine = await readProgressRow(env.DB, wallet);
    const spins = (await env.DB.prepare("SELECT * FROM wheel_spins WHERE wallet = ? ORDER BY created_at DESC LIMIT 20").bind(wallet).all()).results || [];
    const payouts = (await env.DB.prepare("SELECT * FROM wheel_payouts WHERE wallet = ? ORDER BY created_at DESC LIMIT 20").bind(wallet).all()).results || [];
    const byId = new Map(payouts.map(p => [p.id, p]));
    const last = spins[0];
    const nextSpinAt = last ? Math.max(last.created_at + WHEEL_COOLDOWN_SECONDS, last.day === day ? Math.floor(Date.parse(day + "T00:00:00Z") / 1000) + 86400 : 0) : 0;
    const actions = mine ? mine.progress.miningStats.actions : 0;
    const mineDays = mine ? mine.progress.miningStats.days : 0;
    out.me = {
      canSpin: !!mine && nextSpinAt <= now, nextSpinAt, synced: !!mine,
      mineActions: actions, mineDays, onchainPrizesUnlocked: onchainUnlocked(mine && mine.progress, cfg),
      history: spins.map(s => publicSpin(s, byId.get(s.id)))
    };
  }
  return json(request, out);
}

async function handleWheelSpin(request, env, ctx) {
  const cfg = wheelConfig(env);
  if (!env.PLAYER_SESSION_SECRET || !cfg.active) return json(request, { ok: false, error: "The Lucky Wheel is not open yet." }, 503);
  const session = await verifyPlayerSession(request, env);
  if (!session || !cfg.openFor(session.walletAddress)) return json(request, { ok: false, error: session ? "The Lucky Wheel is not open yet." : "Sign in with Klever Wallet to spin." }, session ? 503 : 401);
  const wallet = session.walletAddress;
  const db = env.DB;
  if (!(await wheelTablesReady(db))) return json(request, { ok: false, error: "The Lucky Wheel is not open yet." }, 503);
  const limit = await checkChatRateLimit(db, request, "wheel", 20);
  if (!limit.allowed) return json(request, { ok: false, error: "Too many requests. Wait a moment." }, 429);
  // The request body is ignored on purpose: nothing the phone sends can influence the prize.

  const now = nowSeconds(), day = utcDay(now * 1000);
  const recentSpin = () => db.prepare("SELECT * FROM wheel_spins WHERE wallet = ? AND (created_at > ? OR day = ?) ORDER BY created_at DESC LIMIT 1").bind(wallet, now - WHEEL_COOLDOWN_SECONDS, day).first();
  const already = async (s) => json(request, {
    ok: false, alreadySpun: true, error: "You already used today's free spin.",
    nextSpinAt: Math.max(s.created_at + WHEEL_COOLDOWN_SECONDS, s.day === day ? Math.floor(Date.parse(day + "T00:00:00Z") / 1000) + 86400 : 0),
    last: publicSpin(s, await db.prepare("SELECT * FROM wheel_payouts WHERE id = ?").bind(s.id).first())
  }, 409);

  const first = await recentSpin();
  if (first) return already(first);
  const avail0 = await wheelAvailability(db, cfg, day);
  const slices = wheelSlices(cfg, avail0);
  const slice = drawSlice(slices); // drawn ONCE: a retry below never re-rolls the prize
  const spinId = randomId();

  for (let attempt = 0; attempt < 4; attempt++) {
    const mine = await readProgressRow(db, wallet);
    if (!mine) return json(request, { ok: false, error: "Sync your progress first." }, 409);
    const avail = attempt === 0 ? avail0 : await wheelAvailability(db, cfg, day);
    const unlocked = onchainUnlocked(mine.progress, cfg);

    // ---- decide what this slice pays right now ----
    let kind = "game", assetId = null, units = 0, give = slice.give || null, note = null, nftItem = null, label = slice.label;
    if (slice.kind !== "game") {
      let ok = unlocked;
      if (!unlocked) note = "SAVO, KLV and NFT prizes unlock after " + cfg.minMineActions + " mining actions on at least " + cfg.minMineDays + " different days.";
      if (ok && slice.kind === "savo" && avail.used.savo + slice.units > cfg.savoPool) { ok = false; note = "Today's SAVO pool is used up."; }
      if (ok && slice.kind === "klv" && (!cfg.klvEnabled || avail.used.klv + cfg.klvPrize > cfg.klvPool)) { ok = false; note = "Today's KLV pool is used up."; }
      if (ok && slice.kind === "nft") {
        const items = avail.nftItems;
        if (!cfg.nftEnabled || avail.used.nft >= cfg.nftDaily || !items.length) { ok = false; note = "No NFT is available right now."; }
        else nftItem = items[Math.floor(randomUnit() * items.length)];
      }
      if (ok) {
        kind = slice.kind;
        give = null;
        if (kind === "savo") { assetId = WHEEL_SAVO_ASSET; units = slice.units; }
        if (kind === "klv") { assetId = "KLV"; units = cfg.klvPrize; label = formatKlv(units) + " KLV"; }
        if (kind === "nft") { assetId = nftItem.asset_id; units = 1; label = nftItem.name + " (NFT)"; }
      } else {
        give = slice.fallback;
        label = rewardLabel(give);
      }
    }

    // ---- one atomic write: spin + payout or reward, guarded against every race ----
    const statements = [
      guardStatement(db, "NOT EXISTS (SELECT 1 FROM wheel_spins WHERE wallet = ? AND (created_at > ? OR day = ?))", wallet, now - WHEEL_COOLDOWN_SECONDS, day)
    ];
    if (kind === "savo") statements.push(guardStatement(db, "(SELECT COALESCE(SUM(units), 0) FROM wheel_spins WHERE day = ? AND prize_kind = 'savo') + ? <= ?", day, units, cfg.savoPool));
    if (kind === "klv") statements.push(guardStatement(db, "(SELECT COALESCE(SUM(units), 0) FROM wheel_spins WHERE day = ? AND prize_kind = 'klv') + ? <= ?", day, units, cfg.klvPool));
    if (kind === "nft") {
      statements.push(guardStatement(db, "(SELECT COUNT(*) FROM wheel_spins WHERE day = ? AND prize_kind = 'nft') < ?", day, cfg.nftDaily));
      statements.push(guardStatement(db, "EXISTS (SELECT 1 FROM wheel_nft_items WHERE asset_id = ? AND status = 'available')", assetId));
      statements.push(db.prepare("UPDATE wheel_nft_items SET status = 'reserved', spin_id = ? WHERE asset_id = ? AND status = 'available'").bind(spinId, assetId));
    }
    statements.push(db.prepare(
      "INSERT INTO wheel_spins (id, wallet, day, created_at, prize_key, prize_kind, asset_id, units, reward_json, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(spinId, wallet, day, now, slice.key, kind, assetId, units, JSON.stringify({ label, give }), note));
    if (kind !== "game") {
      statements.push(db.prepare(
        "INSERT INTO wheel_payouts (id, wallet, kind, asset_id, units, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)"
      ).bind(spinId, wallet, kind, assetId, units, now, now));
    }
    let progress = mine.progress;
    if (give) {
      applyGameReward(progress, give);
      statements.push(guardStatement(db, "(SELECT version FROM player_progress WHERE wallet_address = ?) = ?", wallet, mine.version));
      statements.push(updateProgressStatement(db, wallet, progress));
    }
    let results = null;
    try { results = await runGuardedBatch(db, statements); }
    catch (error) {
      if (!/UNIQUE constraint failed/i.test(String(error && (error.message || error)))) throw error;
    }
    if (results) {
      if (kind !== "game" && cfg.payoutsEnabled && ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(processWheelPayouts(env, 20000).catch(() => {}));
      return json(request, {
        ok: true,
        result: {
          spinId, slice: slice.key, kind, label, note,
          payout: kind === "game" ? null : { status: "pending", automatic: cfg.payoutsEnabled }
        },
        nextSpinAt: now + WHEEL_COOLDOWN_SECONDS,
        version: give ? mine.version + 1 : mine.version,
        progress: give ? progress : mine.progress
      });
    }
    // Something changed meanwhile: a spin from another tab, a budget, an NFT, or the progress version.
    const again = await recentSpin();
    if (again) return already(again);
  }
  return json(request, { ok: false, error: "The wheel is busy. Please try again." }, 409);
}

// ---- automatic payouts -----------------------------------------------------------------------------
async function callSigner(env, payout) {
  const response = await env.REWARD_SIGNER.fetch("https://reward-signer/payout", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Signer-Token": env.SIGNER_SHARED_SECRET },
    body: JSON.stringify({ payoutId: payout.id, to: payout.wallet, assetId: payout.asset_id, units: payout.units })
  });
  let body = null;
  try { body = await response.json(); } catch {}
  return body && typeof body.status === "string" ? body : { status: "unavailable" };
}
// Double check of a confirmed payout on the blockchain, independently of the signer.
function checkPayoutTx(tx, payout, cfg) {
  if (tx.status !== "success" || (tx.resultCode && tx.resultCode !== "Ok")) return "failed";
  const c = Array.isArray(tx.contract) ? tx.contract : [];
  if (tx.sender !== cfg.rewardsWallet || c.length !== 1 || Number(c[0].type) !== 0 || !c[0].parameter) return "mismatch";
  if (c[0].parameter.toAddress !== payout.wallet || Number(c[0].parameter.amount) !== payout.units || transferAsset(tx, 0) !== payout.asset_id) return "mismatch";
  return null;
}
// Pauses ALL payouts. The current reason is kept in wheel_state 'breaker'; every pause is also logged
// as its own row ('pause_log:<time>:<id>') so the history of reasons stays in D1.
async function tripWheelBreaker(db, reason, seconds) {
  const now = nowSeconds();
  const text = String(reason).slice(0, 200);
  await db.batch([
    db.prepare("INSERT INTO wheel_state (key, value, expires_at) VALUES ('breaker', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at")
      .bind(text, now + seconds),
    db.prepare("INSERT INTO wheel_state (key, value, expires_at) VALUES (?, ?, 0)").bind("pause_log:" + now + ":" + randomId(), text)
  ]);
}
// Payouts are paused while the 24-hour breaker runs AND, after it, for as long as any payout is still
// in 'review'. A payout leaves 'review' only by a manual decision of the owner in D1 (see
// signer/README.md, "Resolving a pause"); nothing resumes payouts automatically while one is unresolved.
async function wheelPauseState(db, now) {
  const breaker = await db.prepare("SELECT value, expires_at FROM wheel_state WHERE key = 'breaker'").first();
  const row = await db.prepare("SELECT COUNT(*) AS n FROM wheel_payouts WHERE status = 'review'").first();
  const unresolved = row ? Number(row.n) : 0;
  const active = !!breaker && Number(breaker.expires_at) > now;
  if (!active && !unresolved) return { paused: false, unresolved: 0 };
  return { paused: true, reason: breaker ? breaker.value : "payout in review", until: active ? Number(breaker.expires_at) : null, manualReviewNeeded: unresolved > 0, unresolved };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Pays queued prizes, oldest first, one at a time. Safe to run from many places at once (cron, after a
// spin): a lease in D1 lets only one runner work, and the signer refuses to pay any prize twice.
async function processWheelPayouts(env, budgetMs = 25000) {
  const cfg = wheelConfig(env);
  if (!cfg.payoutsEnabled || !env.DB || !(await wheelTablesReady(env.DB))) return { ran: false };
  const db = env.DB;
  const started = Date.now();
  const lease = randomId();
  const t0 = nowSeconds();
  const got = await db.prepare(
    "INSERT INTO wheel_state (key, value, expires_at) VALUES ('payout_lease', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at WHERE wheel_state.expires_at < ?"
  ).bind(lease, t0 + Math.ceil(budgetMs / 1000) + 30, t0).run();
  if (!got || !got.meta || got.meta.changes !== 1) return { ran: false, busy: true };
  const done = { paid: 0, pending: 0, stopped: null };
  const pollMs = envInt(env, "WHEEL_PAYOUT_POLL_MS", 3000, 10000);
  try {
    while (Date.now() - started < budgetMs) {
      const now = nowSeconds();
      // Checked before EVERY payout: nothing is sent while a pause is active.
      if ((await wheelPauseState(db, now)).paused) { done.stopped = "breaker"; break; }
      const p = await db.prepare(
        "SELECT * FROM wheel_payouts WHERE status IN ('sending', 'queued', 'waiting') ORDER BY CASE status WHEN 'sending' THEN 0 ELSE 1 END, created_at, id LIMIT 1"
      ).first();
      if (!p) break;
      let r;
      try { r = await callSigner(env, p); } catch { r = { status: "unavailable" }; }
      const setStatus = (status, extra = {}) => db.prepare(
        "UPDATE wheel_payouts SET status = ?, tx_hash = COALESCE(?, tx_hash), attempts = MAX(attempts, ?), last_error = ?, updated_at = ? WHERE id = ? AND status <> 'paid'"
      ).bind(status, extra.txHash || null, extra.attempts || 0, extra.error || null, nowSeconds(), p.id);
      const logTx = (hash, status) => db.prepare(
        "INSERT INTO wheel_payout_txs (tx_hash, payout_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tx_hash) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at"
      ).bind(hash, p.id, status, nowSeconds(), nowSeconds());
      const validHash = h => typeof h === "string" && KLV_TX_HASH.test(h);

      if (r.status === "confirmed" && validHash(r.txHash)) {
        let lookup;
        try { lookup = await fetchKleverTransaction(cfg, r.txHash); } catch { lookup = { found: false }; }
        if (!lookup.found) { await db.batch([setStatus("sending", { txHash: r.txHash, attempts: r.attempts }), logTx(r.txHash, "sent")]); done.pending++; await sleep(pollMs); continue; }
        const problem = checkPayoutTx(lookup.tx, p, cfg);
        if (problem) {
          await db.batch([setStatus("review", { txHash: r.txHash, error: "on-chain check: " + problem }), logTx(r.txHash, "mismatch")]);
          await tripWheelBreaker(db, "payout " + p.id + " did not match on chain", 24 * 3600);
          done.stopped = "mismatch"; break;
        }
        const statements = [
          db.prepare("UPDATE wheel_payouts SET status = 'paid', tx_hash = ?, attempts = MAX(attempts, ?), last_error = NULL, paid_at = ?, updated_at = ? WHERE id = ? AND status <> 'paid'")
            .bind(r.txHash, r.attempts || 1, nowSeconds(), nowSeconds(), p.id),
          logTx(r.txHash, "success"),
          db.prepare("INSERT OR IGNORE INTO used_payments (tx_hash, source, reference, wallet) VALUES (?, 'wheel_payout', ?, ?)").bind(r.txHash, p.id, p.wallet)
        ];
        if (p.kind === "nft") statements.push(db.prepare("UPDATE wheel_nft_items SET status = 'delivered' WHERE spin_id = ?").bind(p.id));
        await db.batch(statements);
        done.paid++;
        continue;
      }
      if (r.status === "pending" || r.status === "busy") {
        const st = [setStatus("sending", { txHash: validHash(r.txHash) ? r.txHash : null, attempts: r.attempts })];
        if (validHash(r.txHash)) st.push(logTx(r.txHash, "sent"));
        await db.batch(st);
        done.pending++;
        await sleep(pollMs);
        continue;
      }
      if (r.status === "insufficient_funds" || r.status === "limit" || r.status === "paused") {
        await setStatus("waiting", { error: r.status + (r.error ? ": " + r.error : "") }).run();
        done.stopped = r.status; break;
      }
      if (r.status === "review" || r.status === "refused") {
        // Any payout in review, whatever the cause (refusal, 3 failed transactions, executed but not
        // visible after an hour...), pauses ALL payouts: 24 hours, then until a person resolves it.
        await setStatus("review", { error: r.status + (r.error ? ": " + r.error : "") }).run();
        await tripWheelBreaker(db, (r.status === "refused" ? "signer refused payout " : "payout in review ") + p.id + (r.error ? ": " + r.error : ""), 24 * 3600);
        done.stopped = r.status; break;
      }
      done.stopped = "unavailable"; break; // network trouble: try again on the next run
    }
  } finally {
    await db.prepare("UPDATE wheel_state SET expires_at = 0 WHERE key = 'payout_lease' AND value = ?").bind(lease).run();
  }
  return { ran: true, ...done };
}

// Marks NFT prizes available only when the rewards wallet really holds them on the blockchain, and
// hides them again when it no longer does. Reserved and delivered items are never touched.
async function verifyWheelNfts(env) {
  const cfg = wheelConfig(env);
  if (!cfg.active || !cfg.nftEnabled || !cfg.rewardsWallet || !env.DB || !(await wheelTablesReady(env.DB))) return { ran: false };
  const db = env.DB;
  const items = (await db.prepare("SELECT asset_id, status FROM wheel_nft_items WHERE status IN ('unverified', 'available') LIMIT 500").all()).results || [];
  if (!items.length) return { ran: true, checked: 0 };
  const response = await fetch(cfg.api + "/v1.0/address/" + cfg.rewardsWallet, { headers: { Accept: "application/json" } });
  let body = null; try { body = await response.json(); } catch {}
  const assets = response.ok && body && body.data && body.data.account && body.data.account.assets;
  if (!assets || typeof assets !== "object") return { ran: false };
  const now = nowSeconds();
  let available = 0;
  for (const item of items) {
    const held = cfg.nftCollections.includes(nftCollectionOf(item.asset_id)) && assets[item.asset_id] && Number(assets[item.asset_id].balance) >= 1;
    if (held) available++;
    await db.prepare("UPDATE wheel_nft_items SET status = ?, verified_at = ? WHERE asset_id = ? AND status IN ('unverified', 'available')")
      .bind(held ? "available" : "unverified", held ? now : null, item.asset_id).run();
  }
  return { ran: true, checked: items.length, available };
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") {
      if (origin && !isAllowedOrigin(origin)) {
        return new Response(null, { status: 403, headers: corsHeaders(request) });
      }
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/api/health") {
      return json(request, {
        ok: true,
        service: "SAVO LEGENDS Campfire Chat",
        database: Boolean(env.DB),
        message: "Chat API is online"
      });
    }

    if (!url.pathname.startsWith("/api/")) {
      return json(request, { ok: false, error: "Not found" }, 404);
    }

    if (!env.DB) {
      return json(request, { ok: false, error: "D1 database binding is missing." }, 503);
    }

    if (origin && !isAllowedOrigin(origin)) {
      return json(request, { ok: false, error: "Origin not allowed." }, 403);
    }

    try {
      await ensureSchema(env.DB);

      const tournamentParticipantsMatch = url.pathname.match(/^\/api\/tournaments\/(\d+)\/participants$/);
      if (tournamentParticipantsMatch && request.method === "GET") {
        const tournamentId = Number(tournamentParticipantsMatch[1]);
        if (!Number.isSafeInteger(tournamentId) || tournamentId < 1) {
          return json(request, { ok: false, error: "Invalid tournament ID." }, 400);
        }

        const tournament = await env.DB.prepare(
          "SELECT id, name, status FROM tournaments WHERE id = ?"
        ).bind(tournamentId).first();
        if (!tournament) {
          return json(request, { ok: false, error: "Tournament not found." }, 404);
        }

        const result = await env.DB.prepare(
          "SELECT player_id, score, placement, status, joined_at FROM tournament_participants WHERE tournament_id = ? ORDER BY CASE WHEN placement IS NULL THEN 1 ELSE 0 END, placement ASC, score DESC, joined_at ASC LIMIT 200"
        ).bind(tournamentId).all();

        return json(request, {
          ok: true,
          tournament,
          participants: result.results || []
        });
      }

      if (url.pathname === "/api/tournaments" && request.method === "GET") {
        const result = await env.DB.prepare(
          "SELECT id, name, description, prize_klv, status, start_at, end_at FROM tournaments ORDER BY start_at ASC LIMIT 100"
        ).all();

        return json(request, { ok: true, tournaments: result.results || [] });
      }

      if (url.pathname === "/api/player/profile" && (request.method === "GET" || request.method === "PATCH")) {
        return await handlePlayerProfile(request, env);
      }

      if (url.pathname === "/api/player/progress" && (request.method === "GET" || request.method === "PUT")) {
        return await handlePlayerProgress(request, env);
      }
      if (url.pathname === "/api/player/mine" && request.method === "POST") {
        return await handlePlayerMine(request, env);
      }
      // Public: tells the arena page whether prizes are open to everyone.
      if (url.pathname === "/api/arena/status" && request.method === "GET") {
        // outfits: ARENA_TEST_WALLETS may wear every outfit. outfitShop: what everyone else owns, and the prices when the shop is open for them.
        const session = env.PLAYER_SESSION_SECRET ? await verifyPlayerSession(request, env) : null;
        const outfits = !!session && arenaOpenFor({ ARENA_TEST_WALLETS: env.ARENA_TEST_WALLETS }, session.walletAddress);
        const shop = await outfitView(env, session ? session.walletAddress : null);
        let adventure = {};
        if (arenaAdventureOpenFor(env, session ? session.walletAddress : null)) {
          const row = session ? await readProgressRow(env.DB, session.walletAddress) : null;
          adventure = { adventure: { cleared: row ? sanitizeArena(row.progress && row.progress.arena).adventure.cleared : 0 } };
        }
        return json(request, { ok: true, open: arenaOpenFor(env, null), rivals: arenaRivalsFor(env, null), prizes: ARENA_REWARDS.slice(0, arenaRivalsFor(env, null)), ...(outfits ? { outfits } : {}), ...(shop.enabled || shop.owned.length ? { outfitShop: shop } : {}), ...adventure });
      }
      if (url.pathname === "/api/rankings/cup" && request.method === "GET") {
        return await handleCupRanking(request, env);
      }
      if (url.pathname === "/api/rankings/arena" && request.method === "GET") {
        return await handleArenaRanking(request, env);
      }
      if (url.pathname === "/api/rankings/miners" && request.method === "GET") {
        return await handleMinerRankings(request, env);
      }
      if (url.pathname === "/api/player/missions" && request.method === "GET") {
        return await handleDailyMissions(request, env, "list");
      }
      if (url.pathname === "/api/player/missions/claim" && request.method === "POST") {
        return await handleDailyMissions(request, env, "claim");
      }
      if (url.pathname === "/api/player/mining/cycle" && request.method === "GET") {
        return await handleMiningCycle(request, env, "status");
      }
      if (["/api/player/mining/start", "/api/player/mining/collect"].includes(url.pathname) && request.method === "POST") {
        return await handleMiningCycle(request, env, url.pathname.slice("/api/player/mining/".length));
      }
      if (url.pathname === "/api/market/offers" && request.method === "GET") {
        return await handleMarketList(request, env);
      }
      if (["/api/player/market/create", "/api/player/market/accept", "/api/player/market/cancel"].includes(url.pathname) && request.method === "POST") {
        return await handleMarketAction(request, env, url.pathname.slice("/api/player/market/".length));
      }

      if (url.pathname === "/api/shop/products" && request.method === "GET") {
        return await handleShopProducts(request, env);
      }
      if (["/api/player/shop/order", "/api/player/shop/confirm"].includes(url.pathname) && request.method === "POST") {
        return await handleShopAction(request, env, url.pathname.slice("/api/player/shop/".length));
      }
      if (url.pathname === "/api/swamp/weapons" && request.method === "GET") {
        return await handleSwampWeaponList(request, env);
      }
      if (["/api/player/swamp-weapons/order", "/api/player/swamp-weapons/confirm"].includes(url.pathname) && request.method === "POST") {
        return await handleSwampWeaponAction(request, env, url.pathname.slice("/api/player/swamp-weapons/".length));
      }
      if (url.pathname === "/api/shop/outfits" && request.method === "GET") {
        return await handleOutfitList(request, env);
      }
      if (["/api/player/outfits/order", "/api/player/outfits/confirm"].includes(url.pathname) && request.method === "POST") {
        return await handleOutfitAction(request, env, url.pathname.slice("/api/player/outfits/".length));
      }
      if (url.pathname === "/api/market/klv-offers" && request.method === "GET") {
        return await handleKlvMarketList(request, env);
      }
      if (["/api/player/klv-market/create", "/api/player/klv-market/reserve", "/api/player/klv-market/confirm", "/api/player/klv-market/cancel"].includes(url.pathname) && request.method === "POST") {
        return await handleKlvMarketAction(request, env, url.pathname.slice("/api/player/klv-market/".length));
      }
      if (url.pathname === "/api/wheel/status" && request.method === "GET") {
        return await handleWheelStatus(request, env);
      }
      if (url.pathname === "/api/player/wheel/spin" && request.method === "POST") {
        return await handleWheelSpin(request, env, ctx);
      }
      if (url.pathname.startsWith("/api/player/") && request.method === "POST") {
        const action = url.pathname.slice("/api/player/".length);
        if (Object.prototype.hasOwnProperty.call(ACTIONS, action)) return await handlePlayerAction(request, env, action);
      }

      if (url.pathname === "/api/auth/challenge" && request.method === "POST") {
        return await handleAuthChallenge(request, env);
      }

      if (url.pathname === "/api/auth/verify" && request.method === "POST") {
        return await handleAuthVerify(request, env);
      }

      if (url.pathname === "/api/messages" && request.method === "GET") {
        const after = Math.max(0, Number(url.searchParams.get("after") || 0));
        // One name per wallet: every message from a wallet shows the name that wallet uses now
        // (its latest chat name), so the same address never appears under different names.
        const result = after > 0
          ? await env.DB.prepare(
              "SELECT m.id, " + CHAT_CURRENT_NAME + " AS display_name, m.wallet_address, m.message, m.created_at FROM savo_chat_messages m WHERE m.room_key = ? AND m.id > ? ORDER BY m.id ASC LIMIT 100"
            ).bind("campfire-main", after).all()
          : await env.DB.prepare(
              "SELECT m.id, " + CHAT_CURRENT_NAME + " AS display_name, m.wallet_address, m.message, m.created_at FROM (SELECT id, display_name, wallet_address, message, created_at FROM savo_chat_messages WHERE room_key = ? ORDER BY id DESC LIMIT 50) m ORDER BY m.id ASC"
            ).bind("campfire-main").all();

        // The full wallet address is never sent to other players, only a short tag.
        return json(request, { ok: true, messages: (result.results || []).map(withWalletTag) });
      }

      if (url.pathname === "/api/messages" && request.method === "POST") {
        const contentLength = Number(request.headers.get("Content-Length") || 0);
        if (contentLength > 4096) return json(request, { ok: false, error: "Request too large." }, 413);

        // Only signed-in players can post, and the message is bound to the wallet that signed in.
        const session = await verifyPlayerSession(request, env);
        if (!session) return json(request, { ok: false, error: "Sign in with Klever Wallet to chat." }, 401);
        const wallet = session.walletAddress;

        const limit = await checkChatRateLimit(env.DB, request);
        if (!limit.allowed) {
          return json(request, { ok: false, error: "Message limit reached. Please wait one minute." }, 429);
        }

        let body;
        try {
          body = await request.json();
        } catch {
          return json(request, { ok: false, error: "Invalid JSON body." }, 400);
        }

        const message = String(body.message || "").trim();
        if (!message) return json(request, { ok: false, error: "Write a message first." }, 400);
        if (message.length > 500) return json(request, { ok: false, error: "Message is too long (500 characters maximum)." }, 400);

        // Every wallet always has a user name. A player who types no name (or the generic
        // "Player") keeps the name the wallet already uses in the chat; a new wallet gets its
        // profile name, or else "Player-" plus the end of its address (unique per wallet).
        let displayName = String(body.displayName || "").trim().replace(/[<>]/g, "").slice(0, 24);
        if (/^klv1[0-9a-z]{6,}/i.test(displayName)) {
          return json(request, { ok: false, error: "A player name cannot look like a wallet address." }, 400);
        }
        if (displayName.length < 2 || /^player$/i.test(displayName)) {
          displayName = await chatDefaultName(env.DB, wallet);
        }
        if (/^player-/i.test(displayName) && displayName.toUpperCase() !== ("Player-" + wallet.slice(-6)).toUpperCase()) {
          return json(request, { ok: false, error: "Names like Player-XXXXXX are given automatically. Choose a different name." }, 400);
        }

        // A name belongs to the first wallet that used it in verified messages. Older messages
        // without a wallet (sent before sign-in was required) do not reserve any name.
        const owner = await env.DB.prepare(
          "SELECT wallet_address FROM savo_chat_messages WHERE lower(display_name) = lower(?) AND wallet_address IS NOT NULL AND wallet_address <> ? LIMIT 1"
        ).bind(displayName, wallet).first();
        if (owner) {
          return json(request, { ok: false, error: "That player name is already used by another wallet. Choose a different name." }, 409);
        }

        // The wallet comes only from the verified session, never from the request body.
        const inserted = await env.DB.prepare(
          "INSERT INTO savo_chat_messages (room_key, display_name, wallet_address, message) VALUES (?, ?, ?, ?)"
        ).bind("campfire-main", displayName, wallet, message).run();

        const id = Number(inserted.meta?.last_row_id || 0);
        const saved = await env.DB.prepare(
          "SELECT id, display_name, wallet_address, message, created_at FROM savo_chat_messages WHERE id = ?"
        ).bind(id).first();
        return json(request, { ok: true, message: withWalletTag(saved) }, 201);
      }

      return json(request, { ok: false, error: "Not found." }, 404);
    } catch (error) {
      // Keep internal database details out of public API responses.
      console.error("SAVO LEGENDS chat API error:", error);
      return json(request, { ok: false, error: "Chat service error." }, 500);
    }
  },

  // Cron (wrangler.toml [triggers]): pays queued Lucky Wheel prizes and re-checks NFT stock. Does
  // nothing at all while the wheel and its payouts are off.
  async scheduled(event, env, ctx) {
    const work = (async () => {
      await verifyWheelNfts(env).catch(error => console.error("wheel nft check:", error));
      await processWheelPayouts(env, 25000).catch(error => console.error("wheel payouts:", error));
    })();
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(work);
    return work;
  }
};
