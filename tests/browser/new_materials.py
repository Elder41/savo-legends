"""Stage 2 materials on the page: inventory cards, mining log and cycle collect. Mocked server.
   python3 tests/browser/new_materials.py <repo folder>"""
import json, sys, os, time
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1])
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P():
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 4, "pickaxeCount": 0, "purple": 3, "gold": 2, "gem": 0}, "miningStats": {"actions": 9, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(), "cycle": {"s": int(time.time()) - 1900, "e": int(time.time()) - 100}}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/mining/cycle" in u:
        c = srv["cycle"]
        return J(route, 200, {"ok": True, "enabled": True, "seconds": 1800, "now": int(time.time()), "cycle": None if not c else {"id": "c1", "startedAt": c["s"], "endsAt": c["e"], "secondsLeft": 0, "ready": True, "pickaxe": 4}})
    if "workers.dev/api/player/mining/collect" in u:
        srv["cycle"] = None; srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 30; m["purple"] += 4; m["gem"] += 1
        return J(route, 200, {"ok": True, "enabled": True, "now": int(time.time()), "collected": {"stone": 30, "copper": 0, "iron": 0, "crystal": 0, "purple": 4, "gold": 0, "gem": 1}, "cycle": None, "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/player/mine" in u:
        srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 2; m["purple"] += 1; m["gold"] += 1
        return J(route, 200, {"ok": True, "drops": {"stone": 2, "copper": 0, "iron": 0, "crystal": 0}, "special": {"purple": 1, "gold": 1, "gem": 0},
            "bonus": {"multiplier": 1, "extra": {"stone": 0, "copper": 0, "iron": 0}, "todayExtra": 0, "dailyCap": 1000, "capped": False},
            "version": srv["v"], "miners": m, "miningStats": {"actions": 10, "total": 19}})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": [], "open": False, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 390, "height": 844}); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(800)
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(900)
    pg.click('[data-tab="inventory"]'); pg.wait_for_timeout(300)
    ok("inventory shows the new materials from the server", [T("invPurple"), T("invGold"), T("invGem")] == ["3", "2", "0"])
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(500)
    pg.click("#mineDetails > summary"); pg.click("#smMine"); pg.wait_for_timeout(900)
    ok("mining log tells what was found", "Found: +1 Purple Crystal, +1 Gold Ore!" in T("mineLog"))
    ok("state keeps the new counts", pg.evaluate("[state.miners.purple, state.miners.gold, state.miners.gem]") == [4, 3, 0])
    pg.evaluate("savoMinersWorld.cycleRefresh()"); pg.wait_for_timeout(1300)
    pg.click("#smAuto"); pg.wait_for_timeout(900)
    ok("cycle collect lists the new materials", "+4 purple" in pg.evaluate("document.getElementById('smWorld').innerText") and "+1 gems" in pg.evaluate("document.getElementById('smWorld').innerText"))
    pg.click('[data-tab="inventory"]'); pg.wait_for_timeout(300)
    ok("inventory updated after collect", [T("invPurple"), T("invGem")] == ["8", "1"])
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
