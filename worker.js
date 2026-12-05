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
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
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
        !Number.isInteger(claims.exp) || claims.exp <= now ||
        typeof claims.sub !== "string" || claims.sub.length < 20 || claims.sub.length > 128) {
      return null;
    }
    return { walletAddress: claims.sub };
  } catch {
    return null;
  }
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