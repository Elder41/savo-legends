"""Stage 2 page test: daily missions panel and Bronze/Silver/Gold/Diamond pickaxe names, mocked server.
   python3 tests/browser/daily_missions.py <repo folder> [screenshot folder]"""
import json, sys, os, time
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P(**m):
    base = {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 0}; base.update(m)
    return {"level": 1, "xp": 0, "wins": 0, "crystals": base["crystal"], "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": base, "miningStats": {"actions": 3, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(), "enabled": False, "claimed": set(), "mine": 20, "calls": []}
def missions():
    out = []
    for k, t, target, counter, label in [("mine_20", "Mine 20 times", 20, "mine", "5 crystals"), ("mine_100", "Mine 100 times", 100, "mine", "1 common chest"), ("cycle_1", "<b>Collect</b> a mining cycle", 1, "cycle", "25 stone")]:
        val = min(target, srv["mine"] if counter == "mine" else 0)
        out.append({"key": k, "title": t, "target": target, "progress": val, "done": val >= target, "claimed": k in srv["claimed"], "rewardLabel": label})
    return out
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/missions/claim" in u:
        body = json.loads(req.post_data); srv["calls"].append(("claim", req.headers.get("authorization"), body))
        k = body["mission"]
        if k in srv["claimed"]: return J(route, 409, {"ok": False, "alreadyClaimed": True, "error": "You already claimed this mission today."})
        m = [x for x in missions() if x["key"] == k][0]
        if not m["done"]: return J(route, 409, {"ok": False, "error": "This mission is not complete yet."})
        srv["claimed"].add(k); srv["v"] += 1; srv["p"]["miners"]["crystal"] += 5; srv["p"]["crystals"] += 5
        return J(route, 200, {"ok": True, "result": {"mission": k, "reward": {"crystal": 5}, "rewardLabel": m["rewardLabel"]}, "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/player/missions" in u:
        srv["calls"].append(("list", req.headers.get("authorization")))
        if not srv["enabled"]: return J(route, 200, {"ok": True, "enabled": False})
        return J(route, 200, {"ok": True, "enabled": True, "synced": True, "day": "2026-12-07", "resetsAt": int(time.time()) + 3 * 3600 + 600,
                              "missions": missions(), "mining": {"actionsToday": srv["mine"], "limit": None, "xpToday": 2, "xpCap": 50, "xpEvery": 10}})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/shop/products" in u: return J(route, 200, {"ok": True, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": [], "open": False})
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
    hidden = lambda: pg.evaluate("document.getElementById('dmPanel').classList.contains('hidden')")
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
    pg.click('[data-tab="rewards"]'); pg.wait_for_timeout(400)
    ok("server has missions off: panel hidden", hidden())
    srv["enabled"] = True
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(300)
    pg.click("#smBtnMore"); pg.click("#smBtnDaily"); pg.wait_for_timeout(600)
    ok("Daily button in the mine opens Rewards with the missions", not hidden() and pg.evaluate("!document.getElementById('rewards').classList.contains('hidden')"))
    ok("list read with the session", ("list", "Bearer TOKEN-A") in srv["calls"])
    ok("three missions, progress and rewards", T("dmList").count("Reward:") == 3 and "Mine 20 times" in T("dmList") and "5 crystals" in T("dmList"))
    ok("mining today and XP shown", "Mining today: 20 actions" in T("dmInfo") and "+2 / 50 XP" in T("dmInfo"))
    ok("server text escaped", pg.evaluate("document.querySelectorAll('#dmList b b').length") == 0 and "<b>Collect</b>" in T("dmList"))
    btns = pg.evaluate("[...document.querySelectorAll('#dmList .dmBtn')].map(b => [b.textContent, b.disabled])")
    ok("only the completed mission can be claimed", btns[0] == ["Claim", False] and btns[1] == ["20 / 100", True] and btns[2][1])
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, "daily_missions_1.png"))
    before = pg.evaluate("state.miners.crystal")
    pg.click("#dmList .dmBtn >> nth=0"); pg.wait_for_timeout(700)
    claims = [c for c in srv["calls"] if c[0] == "claim"]
    ok("claim sends only the mission key", len(claims) == 1 and claims[0][2] == {"mission": "mine_20"} and claims[0][1] == "Bearer TOKEN-A")
    ok("reward shown and added", "+5 crystals" in T("dmStatus") and pg.evaluate("state.miners.crystal") == before + 5)
    ok("claimed mission shows Claimed", "Claimed ✓" in T("dmList"))
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, "daily_missions_2.png"))
    pg.click('[data-tab="miners"]'); pg.click("#mineDetails > summary"); pg.wait_for_timeout(300)
    ok("pickaxe names: Silver for level 2", "Silver Pickaxe" in T("pickaxeLevel") and "Gold Pickaxe" in T("forgeRecipe"))
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
