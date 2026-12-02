const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400"
};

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
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "SAVO LEGENDS Campfire Chat",
        database: Boolean(env.DB),
        message: "Chat API is online"
      });
    }

    if (!url.pathname.startsWith("/api/")) {
      return json({ ok: false, error: "Not found" }, 404);
    }

    if (!env.DB) {
      return json({ ok: false, error: "D1 database binding is missing. Add a D1 binding named DB in Worker settings." }, 503);
    }

    try {
      await ensureSchema(env.DB);

      if (url.pathname === "/api/messages" && request.method === "GET") {
        const room = "campfire-main";
        const after = Math.max(0, Number(url.searchParams.get("after") || 0));
        let result;
        if (after > 0) {
          result = await env.DB.prepare(
            "SELECT id, display_name, message, created_at FROM savo_chat_messages WHERE room_key = ? AND id > ? ORDER BY id ASC LIMIT 100"
          ).bind(room, after).all();
        } else {
          result = await env.DB.prepare(
            "SELECT id, display_name, message, created_at FROM (SELECT id, display_name, message, created_at FROM savo_chat_messages WHERE room_key = ? ORDER BY id DESC LIMIT 50) ORDER BY id ASC"
          ).bind(room).all();
        }
        return json({ ok: true, messages: result.results || [] });
      }

      if (url.pathname === "/api/messages" && request.method === "POST") {
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }
        const displayName = String(body.displayName || "Player").trim().replace(/[<>]/g, "").slice(0, 24);
        const message = String(body.message || "").trim().slice(0, 500);
        const walletAddress = body.walletAddress ? String(body.walletAddress).slice(0, 128) : null;
        if (!message) return json({ ok: false, error: "Write a message first." }, 400);
        if (!displayName) return json({ ok: false, error: "Enter a player name." }, 400);

        const inserted = await env.DB.prepare(
          "INSERT INTO savo_chat_messages (room_key, display_name, wallet_address, message) VALUES (?, ?, ?, ?)"
        ).bind("campfire-main", displayName, walletAddress, message).run();

        const id = Number(inserted.meta?.last_row_id || 0);
        const saved = await env.DB.prepare(
          "SELECT id, display_name, message, created_at FROM savo_chat_messages WHERE id = ?"
        ).bind(id).first();
        return json({ ok: true, message: saved }, 201);
      }

      return json({ ok: false, error: "Not found" }, 404);
    } catch (error) {
      return json({ ok: false, error: "Chat service error", detail: String(error?.message || error) }, 500);
    }
  }
};
