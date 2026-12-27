"""Ranks button: opens the top miners sheet from the server, escaped, with the player's position.
   python3 tests/browser/rankings.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P():
    return {"level": 2, "xp": 35, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 10}, "miningStats": {"actions": 9, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
calls = []
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/rankings/miners" in u:
        auth = req.headers.get("authorization"); calls.append(auth)
        top = [{"rank": i + 1, "tag": "klv1" + str(i) + "…abcd", "mine": False, "actions": 1000 - i * 50, "level": 3} for i in range(5)]
        top[1]["tag"] = "<img src=x onerror=window.__xss=1>"
        out = {"ok": True, "by": "mining actions", "top": top}
        if auth: out["me"] = {"tag": "klv1x6…du7s", "actions": 9, "rank": 42}
        return J(route, 200, out)
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": P(), "version": 5})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": [], "open": False, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3 if SHOTS else 1)
    pg = ctx.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(800)
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(500)
    pg.click("#smBtnMore"); pg.click("#smBtnRanks"); pg.wait_for_timeout(600)
    ok("Ranks opens the top miners", "🥇" in T("rkList") and "1,000" in T("rkList") and T("rkList").count("Lv 3") == 5)
    ok("signed out: invitation to sign in", "Sign in" in T("rkMe"))
    ok("server text is never run as HTML", not pg.evaluate("window.__xss === 1") and pg.evaluate("document.querySelectorAll('#rkSheet img').length") == 0)
    pg.click("#rkClose"); pg.wait_for_timeout(200)
    ok("close button", pg.evaluate("document.getElementById('rkSheet').classList.contains('hidden')"))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
    pg.click("#smBtnMore"); pg.click("#smBtnRanks"); pg.wait_for_timeout(600)
    ok("signed in: own position, read with the session", "#42" in T("rkMe") and "Bearer TOKEN-A" in calls)
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, "rankings.png"))
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
