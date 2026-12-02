const ALLOWED_ORIGIN = "https://elder41.github.io";
const CORS_BASE = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = { ...CORS_BASE };
  if (origin === ALLOWED_ORIGIN) headers["Access-Control-Allow-Origin"] = ALLOWED_ORIGIN;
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

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") {
      if (origin && origin !== ALLOWED_ORIGIN) {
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

    if (origin && origin !== ALLOWED_ORIGIN) {
      return json(request, { ok: false, error: "Origin not allowed." }, 403);
    }

    try {
      await ensureSchema(env.DB);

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
