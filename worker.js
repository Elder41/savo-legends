 import { verifyKleverMessage } from "./worker/auth-crypto.js";

const ALLOWED_ORIGIN = "https://elder41.github.io";
const ALLOWED_ORIGINS = new Set([
  ALLOWED_ORIGIN,
  "https://feature-klever-signmessage-a.savo-legends.pages.dev",
  "https://fix-cors-approved-preview-or.savo-legends.pages.dev",
  "https://f9ee3f40.savo-legends.pages.dev"
]);
const KLEVER_CHAIN_ID = 38;
const CORS_BASE = {
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = { ...CORS_BASE };
  if (origin && ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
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
    CREATE TABLE IF NOT EXISTS auth_challenges_v2 (
      nonce TEXT PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      message TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      chain_id INTEGER NOT NULL,
      consumed_at INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )
  `).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_auth_challenges_v2_expiry ON auth_challenges_v2(expires_at)").run();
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
}

async function hashClientIp(ip) {
  const bytes = new TextEncoder().encode(ip || "unknown");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

async function checkChatRateLimit(db, request) {
  const ipHash = await hashClientIp(request.headers.get("CF-Connecting-IP"));
  const now = Math.floor(Date.now() / 1000);
  const windowSeconds = 60;
  const maxMessages = 8;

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
        claims.chain_id !== KLEVER_CHAIN_ID ||
        !Number.isInteger(claims.iat) || claims.iat > now + 30 ||
        !Number.isInteger(claims.exp) || claims.exp <= now || claims.exp <= claims.iat ||
        typeof claims.sub !== "string" || claims.sub.length < 20 || claims.sub.length > 128) {
      return null;
    }
    return { walletAddress: claims.sub };
  } catch {
    return null;
  }
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function createPlayerSession(walletAddress, env) {
  if (!env.PLAYER_SESSION_SECRET || env.PLAYER_SESSION_SECRET.length < 32) {
    throw new Error("PLAYER_SESSION_SECRET must be configured with at least 32 characters.");
  }
  const now = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = encodeBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: SESSION_ISSUER,
    aud: SESSION_AUDIENCE,
    sub: walletAddress,
    chain_id: KLEVER_CHAIN_ID,
    iat: now,
    exp: now + 3600
  })));
  const signingInput = header + "." + payload;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.PLAYER_SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput));
  return signingInput + "." + encodeBase64Url(new Uint8Array(signature));
}

function makeAuthMessage(walletAddress, nonce, issuedAt, expiresAt, origin) {
  return [
    "SAVO LEGENDS wallet sign-in",
    "Wallet: " + walletAddress,
    "Nonce: " + nonce,
    "Issued At: " + issuedAt,
    "Expires At: " + expiresAt,
    "Chain ID: " + KLEVER_CHAIN_ID,
    "Origin: " + (origin || ALLOWED_ORIGIN)
  ].join("\n");
}

async function handleAuthChallenge(request, env) {
  if (request.method !== "POST") return json(request, { ok: false, error: "Method not allowed." }, 405);
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 2048) return json(request, { ok: false, error: "Request too large." }, 413);
  let body;
  try { body = await request.json(); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); }
  const walletAddress = typeof body?.walletAddress === "string" ? body.walletAddress : "";
  if (!/^klv1[0-9a-z]{20,80}$/.test(walletAddress)) {
    return json(request, { ok: false, error: "A valid Klever mainnet wallet address is required." }, 400);
  }
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + 300;
  const nonceBytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = Array.from(nonceBytes, byte => byte.toString(16).padStart(2, "0")).join("");
  const message = makeAuthMessage(walletAddress, nonce, issuedAt, expiresAt, request.headers.get("Origin"));
  await env.DB.prepare(
    "INSERT INTO auth_challenges_v2 (nonce, wallet_address, message, issued_at, expires_at, chain_id) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(nonce, walletAddress, message, issuedAt, expiresAt, KLEVER_CHAIN_ID).run();
  await env.DB.prepare("DELETE FROM auth_challenges_v2 WHERE expires_at < ? OR consumed_at IS NOT NULL").bind(issuedAt - 3600).run();
  return json(request, { ok: true, nonce, message, expiresAt, chainId: KLEVER_CHAIN_ID });
}

async function handleAuthVerify(request, env) {
  if (request.method !== "POST") return json(request, { ok: false, error: "Method not allowed." }, 405);
  if (!env.PLAYER_SESSION_SECRET || env.PLAYER_SESSION_SECRET.length < 32) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 4096) return json(request, { ok: false, error: "Request too large." }, 413);
  let body;
  try { body = await request.json(); } catch { return json(request, { ok: false, error: "Invalid JSON body." }, 400); }
  const walletAddress = typeof body?.walletAddress === "string" ? body.walletAddress : "";
  const nonce = typeof body?.nonce === "string" ? body.nonce : "";
  const signature = typeof body?.signature === "string" ? body.signature : "";
  if (!/^klv1[0-9a-z]{20,80}$/.test(walletAddress) || !/^[0-9a-f]{64}$/.test(nonce) || !signature) {
    return json(request, { ok: false, error: "Wallet address, nonce, and signature are required." }, 400);
  }

  const challenge = await env.DB.prepare(
    "SELECT wallet_address, message, issued_at, expires_at, chain_id, consumed_at FROM auth_challenges_v2 WHERE nonce = ?"
  ).bind(nonce).first();
  const now = Math.floor(Date.now() / 1000);
  if (!challenge || challenge.wallet_address !== walletAddress || challenge.consumed_at !== null ||
      Number(challenge.expires_at) <= now || Number(challenge.issued_at) > now + 30 ||
      Number(challenge.chain_id) !== KLEVER_CHAIN_ID) {
    return json(request, { ok: false, error: "Authentication challenge is invalid or expired." }, 401);
  }

  let verified = false;
  try { verified = await verifyKleverMessage(walletAddress, challenge.message, signature); }
  catch (error) {
    console.warn("Klever signature verification failed:", error?.message || "invalid signature");
  }
  if (!verified) return json(request, { ok: false, error: "Wallet signature could not be verified." }, 401);

  const consumed = await env.DB.prepare(
    "UPDATE auth_challenges_v2 SET consumed_at = ? WHERE nonce = ? AND consumed_at IS NULL AND expires_at > ?"
  ).bind(now, nonce, now).run();
  if (Number(consumed.meta?.changes || 0) !== 1) {
    return json(request, { ok: false, error: "Authentication challenge has already been used." }, 409);
  }

  const token = await createPlayerSession(walletAddress, env);
  await env.DB.prepare(
    "INSERT INTO players (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(walletAddress).run();
  await env.DB.prepare(
    "INSERT INTO player_inventory (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(walletAddress).run();
  return json(request, { ok: true, token, tokenType: "Bearer", expiresIn: 3600, walletAddress });
}


function randomUnit() {
  const value = new Uint32Array(1);
  crypto.getRandomValues(value);
  return value[0] / 0x100000000;
}

async function getAuthenticatedWallet(request, env) {
  if (!env.PLAYER_SESSION_SECRET || env.PLAYER_SESSION_SECRET.length < 32) return null;
  const session = await verifyPlayerSession(request, env);
  return session?.walletAddress || null;
}

async function ensurePlayerRows(db, wallet) {
  await db.prepare(
    "INSERT INTO players (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet).run();
  await db.prepare(
    "INSERT INTO player_inventory (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet).run();
  await db.prepare(
    "INSERT INTO player_mining_state (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet).run();
}

async function readMiningState(db, wallet) {
  const inventory = await db.prepare(
    "SELECT mine_stone AS stone, mine_copper AS copper, mine_iron AS iron, mine_crystals AS crystal, pickaxe_level AS pickaxe FROM player_inventory WHERE wallet_address = ?"
  ).bind(wallet).first();
  const stats = await db.prepare(
    "SELECT actions, total FROM player_mining_state WHERE wallet_address = ?"
  ).bind(wallet).first();
  return {
    inventory: inventory || { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1 },
    stats: stats || { actions: 0, total: 0 }
  };
}

async function handlePlayerMining(request, env, action) {
  const wallet = await getAuthenticatedWallet(request, env);
  if (!wallet) {
    return json(request, { ok: false, error: "A verified Klever Wallet session is required." }, 401);
  }
  await ensurePlayerRows(env.DB, wallet);

  if (request.method === "GET" && action === "state") {
    const state = await readMiningState(env.DB, wallet);
    return json(request, { ok: true, ...state });
  }
  if (request.method !== "POST") {
    return json(request, { ok: false, error: "Method not allowed." }, 405);
  }

  if (action === "mine") {
    const now = Math.floor(Date.now() / 1000);
    const cooldown = await env.DB.prepare(
      "UPDATE player_mining_state SET last_mined_at = ? WHERE wallet_address = ? AND last_mined_at <= ?"
    ).bind(now, wallet, now - 2).run();
    if (Number(cooldown.meta?.changes || 0) !== 1) {
      return json(request, { ok: false, error: "Mining is cooling down. Please wait two seconds." }, 429);
    }

    const current = await env.DB.prepare(
      "SELECT pickaxe_level FROM player_inventory WHERE wallet_address = ?"
    ).bind(wallet).first();
    const level = Math.max(1, Math.min(4, Number(current?.pickaxe_level || 1)));
    const multiplier = [1, 2, 3, 5][level - 1];
    const rewards = {
      stone: 1 + Math.floor(randomUnit() * 3) * multiplier,
      copper: randomUnit() < 0.72 ? Math.max(1, Math.floor(randomUnit() * 2) * multiplier) : 0,
      iron: level >= 2 && randomUnit() < 0.4 ? Math.max(1, multiplier) : 0,
      crystal: level >= 3 && randomUnit() < 0.22 ? 1 : 0
    };
    const total = rewards.stone + rewards.copper + rewards.iron + rewards.crystal;
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE player_inventory SET mine_stone = mine_stone + ?, mine_copper = mine_copper + ?, mine_iron = mine_iron + ?, mine_crystals = mine_crystals + ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE wallet_address = ?"
      ).bind(rewards.stone, rewards.copper, rewards.iron, rewards.crystal, wallet),
      env.DB.prepare(
        "UPDATE player_mining_state SET actions = actions + 1, total = total + ? WHERE wallet_address = ?"
      ).bind(total, wallet)
    ]);
    const state = await readMiningState(env.DB, wallet);
    return json(request, { ok: true, rewards, ...state });
  }

  if (action === "upgrade") {
    const current = await env.DB.prepare(
      "SELECT pickaxe_level FROM player_inventory WHERE wallet_address = ?"
    ).bind(wallet).first();
    const level = Math.max(1, Math.min(4, Number(current?.pickaxe_level || 1)));
    const recipes = [
      null,
      { stone: 12, copper: 6, iron: 0, crystal: 0 },
      { stone: 20, copper: 12, iron: 8, crystal: 0 },
      { stone: 30, copper: 20, iron: 15, crystal: 8 }
    ];
    if (level >= 4) {
      return json(request, { ok: false, error: "Your pickaxe is already at maximum level." }, 409);
    }
    const cost = recipes[level];
    const upgraded = await env.DB.prepare(
      "UPDATE player_inventory SET mine_stone = mine_stone - ?, mine_copper = mine_copper - ?, mine_iron = mine_iron - ?, mine_crystals = mine_crystals - ?, pickaxe_level = pickaxe_level + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE wallet_address = ? AND pickaxe_level = ? AND mine_stone >= ? AND mine_copper >= ? AND mine_iron >= ? AND mine_crystals >= ?"
    ).bind(
      cost.stone, cost.copper, cost.iron, cost.crystal, wallet, level,
      cost.stone, cost.copper, cost.iron, cost.crystal
    ).run();
    if (Number(upgraded.meta?.changes || 0) !== 1) {
      return json(request, { ok: false, error: "Not enough materials or the pickaxe changed. Refresh your mining inventory and try again." }, 409);
    }
    const state = await readMiningState(env.DB, wallet);
    return json(request, { ok: true, upgradedTo: level + 1, cost, ...state });
  }

  return json(request, { ok: false, error: "Unknown mining action." }, 404);
}

async function handlePlayerProfile(request, env) {
  if (!env.PLAYER_SESSION_SECRET) {
    return json(request, { ok: false, error: "Player sign-in is not enabled yet." }, 503);
  }
  const session = await verifyPlayerSession(request, env);
  if (!session) return json(request, { ok: false, error: "A verified player session is required." }, 401);

  const wallet = session.walletAddress;
  await env.DB.prepare(
    "INSERT INTO players (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet).run();
  await env.DB.prepare(
    "INSERT INTO player_inventory (wallet_address) VALUES (?) ON CONFLICT(wallet_address) DO NOTHING"
  ).bind(wallet).run();

  if (request.method === "GET") {
    const profile = await env.DB.prepare(
      "SELECT display_name, selected_hero, level, xp, wins, created_at, updated_at FROM players WHERE wallet_address = ?"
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
        "UPDATE players SET display_name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE wallet_address = ?"
      ).bind(displayName, wallet).run();
    }

    if (Object.prototype.hasOwnProperty.call(body, "selectedHero")) {
      if (!ALLOWED_HEROES.has(body.selectedHero)) {
        return json(request, { ok: false, error: "Unknown hero." }, 400);
      }
      await env.DB.prepare(
        "UPDATE players SET selected_hero = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE wallet_address = ?"
      ).bind(body.selectedHero, wallet).run();
    }

    const profile = await env.DB.prepare(
      "SELECT display_name, selected_hero, level, xp, wins, created_at, updated_at FROM players WHERE wallet_address = ?"
    ).bind(wallet).first();
    return json(request, { ok: true, profile });
  }

  return json(request, { ok: false, error: "Method not allowed." }, 405);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") {
      if (origin && !ALLOWED_ORIGINS.has(origin)) {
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

    if (origin && !ALLOWED_ORIGINS.has(origin)) {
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

      if (url.pathname === "/api/auth/challenge") {
        return await handleAuthChallenge(request, env);
      }

      if (url.pathname === "/api/auth/verify") {
        return await handleAuthVerify(request, env);
      }

      if (url.pathname === "/api/player/mining" && request.method === "GET") {
        return await handlePlayerMining(request, env, "state");
      }

      if (url.pathname === "/api/player/mining/mine") {
        return await handlePlayerMining(request, env, "mine");
      }

      if (url.pathname === "/api/player/mining/upgrade") {
        return await handlePlayerMining(request, env, "upgrade");
      }

      if (url.pathname === "/api/player/profile" && (request.method === "GET" || request.method === "PATCH")) {
        return await handlePlayerProfile(request, env);
      }

      if (url.pathname === "/api/messages" && request.method === "GET") {
        const after = Math.max(0, Number(url.searchParams.get("after") || 0));
        const result = after > 0
          ? await env.DB.prepare(
              "SELECT id, display_name, message, created_at FROM savo_chat_messages WHERE room_key = ? AND id > ? ORDER BY id ASC LIMIT 100"
            ).bind("campfire-main", after).all()
          : await env.DB.prepare(
              "SELECT id, display_name, message, created_at FROM (SELECT id, display_name, message, created_at FROM savo_chat_messages WHERE room_key = ? ORDER BY id DESC LIMIT 50) ORDER BY id ASC"
            ).bind("campfire-main").all();

        return json(request, { ok: true, messages: result.results || [] });
      }

      if (url.pathname === "/api/messages" && request.method === "POST") {
        const contentLength = Number(request.headers.get("Content-Length") || 0);
        if (contentLength > 4096) return json(request, { ok: false, error: "Request too large." }, 413);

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

        // walletAddress is deliberately not accepted as proof of identity.
        // Wallet ownership must be verified with a cryptographic signature before it is trusted.
        const inserted = await env.DB.prepare(
          "INSERT INTO savo_chat_messages (room_key, display_name, wallet_address, message) VALUES (?, ?, NULL, ?)"
        ).bind("campfire-main", displayName, message).run();

        const id = Number(inserted.meta?.last_row_id || 0);
        const saved = await env.DB.prepare(
          "SELECT id, display_name, message, created_at FROM savo_chat_messages WHERE id = ?"
        ).bind(id).first();
        return json(request, { ok: true, message: saved }, 201);
      }

      return json(request, { ok: false, error: "Not found." }, 404);
    } catch (error) {
      // Keep internal database details out of public API responses.
      console.error("SAVO LEGENDS chat API error:", error);
      return json(request, { ok: false, error: "Chat service error." }, 500);
    }
  }
};
