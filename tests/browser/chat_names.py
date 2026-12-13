# Campfire Chat names (owner request, 2026-12-13): every wallet shows a user name.
#   python3 tests/browser/chat_names.py .
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
posts = []
LIST = [{"id": 1, "display_name": "OldName", "message": "before sign-in", "created_at": "2026-12-10T10:00:00Z", "wallet_tag": None, "verified": False},
        {"id": 2, "display_name": "ElderLegend", "message": "hello", "created_at": "2026-12-13T10:00:00Z", "wallet_tag": "klv1ab…wxyz", "verified": True}]
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/messages" in u and req.method == "POST":
        body = json.loads(req.post_data); posts.append((req.headers.get("authorization"), body))
        return J(route, 201, {"ok": True, "message": {"id": 3, "display_name": "Player-DU7S" if not body.get("displayName") else body["displayName"],
            "message": body["message"], "created_at": "2026-12-13T11:00:00Z", "wallet_tag": "klv1x6…du7s", "verified": True}})
    if "workers.dev/api/messages" in u: return J(route, 200, {"ok": True, "messages": LIST if "after=0" in u else []})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": None, "version": 0})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": []})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(800)
    T = lambda: pg.evaluate("document.getElementById('chatMessages').innerText")
    ok("verified message shows name and wallet tag", "ElderLegend ✓ klv1ab…wxyz" in T())
    ok("old message without wallet is marked as old, not unverified", "OldName · old message" in T() and "unverified" not in T())
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(300)
    pg.evaluate("document.getElementById('chatName').value=''; document.getElementById('chatInput').value='hi'; document.getElementById('chatForm').requestSubmit()")
    pg.wait_for_timeout(500)
    ok("empty name is sent empty (server keeps the wallet's name), with the session", posts and posts[-1] == ("Bearer TOKEN-A", {"displayName": "", "message": "hi"}))
    ok("the name the server gave is shown and remembered", pg.evaluate("document.getElementById('chatName').value") == "Player-DU7S" and pg.evaluate("localStorage.getItem('savoLegendsChatName')") == "Player-DU7S")
    ok("own message shows with its user name", "Player-DU7S ✓ klv1x6…du7s" in T())
    ok("no page errors", not errs); print(errs) if errs else None
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
