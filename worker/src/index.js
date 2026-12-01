const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

function corsHeaders(origin, allowedOrigin) {
  const allowed = origin === allowedOrigin || origin === "https://elder41.github.io";
  return {
    "access-control-allow-origin": allowed ? origin : "null",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "vary": "Origin"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env.APP_ORIGIN || "https://elder41.github.io");

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const respond = (data, status = 200) => {
      const response = json(data, status);
      const headers = new Headers(response.headers);
      for (const [key, value] of Object.entries(cors)) headers.set(key, value);
      return new Response(response.body, { status: response.status, headers });
    };

    if (url.pathname === "/health" && request.method === "GET") {
      return respond({ ok: true, service: "savo-legends-api", stage: "foundation", payoutsEnabled: false });
    }

    if (url.pathname.startsWith("/api/")) {
      return respond({
        error: "NOT_IMPLEMENTED",
        message: "Player endpoints remain disabled until Klever signed-message authentication is implemented and tested."
      }, 501);
    }

    return respond({ error: "NOT_FOUND" }, 404);
  }
};
