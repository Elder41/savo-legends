"""Page refresh test: updated texts, level/XP in the mine, clearer shop. Mocked server.
   python3 tests/browser/ui_refresh.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P():
    return {"level": 2, "xp": 35, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 10}, "miningStats": {"actions": 9, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P()}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/mine" in u:
        srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 2
        return J(route, 200, {"ok": True, "drops": {"stone": 2, "copper": 0, "iron": 0, "crystal": 0}, "bonus": {"multiplier": 2.04, "extra": {"stone": 0, "copper": 0, "iron": 0}, "todayExtra": 0, "dailyCap": 1000, "capped": False},
            "version": srv["v"], "miners": m, "miningStats": {"actions": 10, "total": 19}, "daily": {"actions": 10, "limit": None, "xpToday": 1, "xpCap": 50, "xpGained": 1}, "level": 2, "xp": 36})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/shop/products" in u:
        return J(route, 200, {"ok": True, "enabled": True, "testMode": False, "mining": {"bonusMax": 4, "dailyCap": 1000},
          "products": [{"id": "pickaxes_10", "name": "10 pickaxes", "pickaxes": 10, "price_klv": "125", "available": True},
                       {"id": "pickaxes_100", "name": "100 pickaxes", "pickaxes": 100, "price_klv": "1100", "available": True},
                       {"id": "pickaxes_1000", "name": "1,000 pickaxes", "pickaxes": 1000, "price_klv": "11000", "available": True}]})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": [], "open": False, "enabled": False})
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
    body = lambda: pg.evaluate("document.body.innerText")
    ok("old prototype texts are gone", all(t not in body() for t in ["No token rewards are paid by this prototype", "Planned regular game reward", "WALLET-SAVED TEST BUILD", "Test build · Progress saved per wallet"]))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(900)
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(1200)
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    ok("mine shows level and XP", T("smCaveSub") == "Cave 1 · Lv 2 · 35/100 XP" and pg.evaluate("document.getElementById('smXpBar').style.width") == "35%")
    pg.click("#mineDetails > summary"); pg.click("#smMine"); pg.wait_for_timeout(1300)
    ok("mining XP from the server updates the level bar", T("smCaveSub") == "Cave 1 · Lv 2 · 36/100 XP" and "+1 XP." in T("mineLog"))
    if SHOTS: pg.evaluate("document.getElementById('smWorld').scrollIntoView()"); pg.screenshot(path=os.path.join(SHOTS, "ui_mine_xp.png"))
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(600)
    ok("shop shows the network fee and the ×4 maximum", "about 3 KLV" in T("shopBoard") and "maximum ×4" in T("shopBoard"))
    ok("100 pack marked Best value", pg.evaluate("[...document.querySelectorAll('#shopBoard .item')].findIndex(c => c.innerText.includes('Best value'))") == 1)
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, "ui_shop.png"))
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
