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

function decodeSignature(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (/^(0x)?[0-9a-fA-F]{128}$/.test(v)) {
    const hex = v.replace(/^0x/, "");
    const bytes = new Uint8Array(64);
    for (let i = 0; i < 64; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(v)) return null;
  try {
    const bytes = decodeBase64Url(v.replace(/=+$/, ""));
    return bytes.length === 64 ? bytes : null;
  } catch {
    return null;
  }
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
  const signature = decodeSignature(parsed.body.signature);
  if (!publicKey || !/^[a-f0-9]{32}$/.test(nonce)) {
    return json(request, { ok: false, error: "Invalid sign-in request." }, 400);
  }
  if (!signature) {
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
    for (const candidate of candidates) {
      if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature, candidate)) {
        valid = true;
        break;
      }
    }
  } catch (error) {
    console.error("SAVO LEGENDS signature check error:", error);
  }
  if (!valid) {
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
  out.battleStartedAt = progressInt(raw.battleStartedAt, 10000000000000);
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
  return out;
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
  next.battleStartedAt = prev.battleStartedAt;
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
  next.miningBonus = { day: "", extra: 0 };
  for (const name of PROGRESS_HEROES) next.heroLevels[name] = Math.min(next.heroLevels[name], c.hero);
  next.miningStats.actions = 0;
  next.miningStats.total = 0;
  next.battleStartedAt = 0;
  next.marketOffers = [];
  return next;
}

function randomFloat() {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0] / 4294967296;
}

function rollMiningDrops(pickaxe) {
  const mult = PICKAXE_MULT[Math.min(Math.max(pickaxe, 1), 4) - 1];
  const stone = 1 + Math.floor(randomFloat() * 3) * mult;
  const copper = randomFloat() < 0.72 ? Math.max(1, Math.floor(randomFloat() * 2) * mult) : 0;
  const iron = pickaxe >= 2 && randomFloat() < 0.4 ? Math.max(1, mult) : 0;
  const crystal = pickaxe >= 3 && randomFloat() < 0.22 ? 1 : 0;
  return { stone, copper, iron, crystal };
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

async function handlePlayerMine(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);
  const wallet = session.walletAddress;

  const limit = await checkChatRateLimit(env.DB, request, "mine", 40);
  if (!limit.allowed) return json(request, { ok: false, error: "Mining too fast. Wait a moment." }, 429);

  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      "SELECT progress_json, version FROM player_progress WHERE wallet_address = ?"
    ).bind(wallet).first();
    let progress = null;
    try { progress = row ? sanitizeProgress(JSON.parse(row.progress_json)) : null; } catch {}
    if (!progress) return json(request, { ok: false, error: "Sync your progress first." }, 409);

    const base = rollMiningDrops(progress.miners.pickaxe);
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

    const result = await env.DB.prepare(
      "UPDATE player_progress SET progress_json = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE wallet_address = ? AND version = ?"
    ).bind(JSON.stringify(progress), wallet, row.version).run();
    if (result && result.meta && result.meta.changes === 1) {
      return json(request, {
        ok: true,
        drops,
        bonus: {
          multiplier: Math.round(bonus.multiplier * 100) / 100,
          extra: bonus.extra,
          todayExtra: progress.miningBonus.extra,
          dailyCap: miningBonusConfig(env).dailyCap,
          capped: bonus.capped
        },
        version: row.version + 1,
        miners: progress.miners,
        miningStats: progress.miningStats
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

const ACTIONS = {
  "chest/open": (progress, body) => {
    const type = body && body.type;
    if (!Object.prototype.hasOwnProperty.call(CHEST_TABLE, type)) return { error: "Unknown chest.", status: 400 };
    if (progress.chests[type] <= 0) return { error: "You do not have this chest.", status: 409 };
    progress.chests[type] -= 1;
    const drops = {};
    for (const [key, min, max, chance] of CHEST_TABLE[type]) {
      if (chance < 1 && randomFloat() >= chance) continue;
      const amount = randomIntBetween(min, max);
      drops[key] = amount;
      if (key === "crystals") addCrystalsTo(progress, amount);
      else progress[key] += amount;
    }
    return { result: { type, drops } };
  },
  "battle/start": (progress, body, now) => {
    const age = now - progress.battleStartedAt;
    if (!progress.battleStartedAt || age < 0 || age > MAX_BATTLE_AGE_MS) progress.battleStartedAt = now;
    return { result: {} };
  },
  "battle/win": (progress, body, now) => {
    const age = now - progress.battleStartedAt;
    if (!progress.battleStartedAt) return { error: "No battle in progress.", status: 409 };
    if (age < MIN_BATTLE_MS) return { error: "That battle was too short to count.", status: 409 };
    progress.battleStartedAt = 0;
    progress.wins += 1;
    progress.xp += 30;
    while (progress.xp >= 100) { progress.xp -= 100; progress.level += 1; }
    addCrystalsTo(progress, 5);
    progress.chests.common += 1;
    return { result: { xp: 30, crystals: 5, commonChests: 1 } };
  },
  "hero/upgrade": (progress, body) => {
    const hero = body && body.hero;
    if (!PROGRESS_HEROES.includes(hero)) return { error: "Unknown hero.", status: 400 };
    const level = progress.heroLevels[hero];
    if (level >= 10) return { error: "Maximum hero level reached.", status: 409 };
    const cost = heroTrainingCostFor(level);
    if (!Object.keys(cost).every(k => progress.miners[k] >= cost[k])) return { error: "Not enough materials.", status: 409 };
    for (const k of Object.keys(cost)) progress.miners[k] -= cost[k];
    progress.crystals = progress.miners.crystal;
    progress.heroLevels[hero] = level + 1;
    return { result: { hero, level: level + 1 } };
  },
  "forge/upgrade": (progress) => {
    const target = progress.miners.pickaxe + 1;
    if (target > 4) return { error: "Your pickaxe is already at maximum level.", status: 409 };
    const cost = { ...PICKAXE_UPGRADE_COST[target], crystal: target === 4 ? 8 : 0 };
    if (!Object.keys(cost).every(k => progress.miners[k] >= cost[k])) return { error: "Not enough materials.", status: 409 };
    for (const k of Object.keys(cost)) progress.miners[k] -= cost[k];
    progress.crystals = progress.miners.crystal;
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

    const outcome = ACTIONS[action](progress, body, Date.now());
    if (outcome.error) return json(request, { ok: false, error: outcome.error }, outcome.status || 400);

    const result = await env.DB.prepare(
      "UPDATE player_progress SET progress_json = ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE wallet_address = ? AND version = ?"
    ).bind(JSON.stringify(progress), wallet, row.version).run();
    if (result && result.meta && result.meta.changes === 1) {
      return json(request, { ok: true, result: outcome.result, version: row.version + 1, progress });
    }
  }
  return json(request, { ok: false, error: "Version conflict. Try again." }, 409);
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
      if (itemCount(mine.progress, giveItem) < giveAmount) return json(request, { ok: false, error: "You do not have enough " + giveItem + "." }, 409);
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
    const seller = await readProgressRow(db, offer.seller_wallet);
    if (!seller) return json(request, { ok: false, error: "This offer is no longer available." }, 409);
    if (itemCount(mine.progress, offer.want_item) < offer.want_amount) {
      return json(request, { ok: false, error: "You do not have enough " + offer.want_item + "." }, 409);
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
      if (itemCount(mine.progress, item) < amount) return json(request, { ok: false, error: "You do not have enough " + item + "." }, 409);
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
      if (!(await readProgressRow(db, wallet))) return json(request, { ok: false, error: "Sync your progress first." }, 409);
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
    if (!order || order.wallet !== wallet) return json(request, { ok: false, error: "Unknown order." }, 404);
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

export default {
  async fetch(request, env) {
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
      if (url.pathname === "/api/market/klv-offers" && request.method === "GET") {
        return await handleKlvMarketList(request, env);
      }
      if (["/api/player/klv-market/create", "/api/player/klv-market/reserve", "/api/player/klv-market/confirm", "/api/player/klv-market/cancel"].includes(url.pathname) && request.method === "POST") {
        return await handleKlvMarketAction(request, env, url.pathname.slice("/api/player/klv-market/".length));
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
        const result = after > 0
          ? await env.DB.prepare(
              "SELECT id, display_name, wallet_address, message, created_at FROM savo_chat_messages WHERE room_key = ? AND id > ? ORDER BY id ASC LIMIT 100"
            ).bind("campfire-main", after).all()
          : await env.DB.prepare(
              "SELECT id, display_name, wallet_address, message, created_at FROM (SELECT id, display_name, wallet_address, message, created_at FROM savo_chat_messages WHERE room_key = ? ORDER BY id DESC LIMIT 50) ORDER BY id ASC"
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

        const displayName = String(body.displayName || "Player").trim().replace(/[<>]/g, "").slice(0, 24);
        const message = String(body.message || "").trim();
        if (!message) return json(request, { ok: false, error: "Write a message first." }, 400);
        if (message.length > 500) return json(request, { ok: false, error: "Message is too long (500 characters maximum)." }, 400);
        if (!displayName) return json(request, { ok: false, error: "Enter a player name." }, 400);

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
  }
};