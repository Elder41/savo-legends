"""Stage 1 page test: mining cycles (Start -> countdown -> Collect) with a mocked server.
   python3 tests/browser/mining_cycles.py <repo folder> [screenshot folder]"""
import json, sys, os, time
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P(**m):
    base = {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 10}; base.update(m)
    return {"level": 1, "xp": 0, "wins": 0, "crystals": base["crystal"], "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": base, "miningStats": {"actions": 3, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(), "enabled": False, "cycle": None, "calls": [], "mines": 0, "skew": 0}
now = lambda: int(time.time()) + srv["skew"]
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/mining/cycle" in u:
        srv["calls"].append(("status", req.headers.get("authorization")))
        if not srv["enabled"]: return J(route, 200, {"ok": True, "enabled": False})
        c = srv["cycle"]
        pub = None if not c else {"id": "c1", "startedAt": c["s"], "endsAt": c["e"], "secondsLeft": max(0, c["e"] - now()), "ready": now() >= c["e"], "pickaxe": 2}
        return J(route, 200, {"ok": True, "enabled": True, "seconds": 1800, "now": now(), "cycle": pub})
    if "workers.dev/api/player/mining/start" in u:
        srv["calls"].append(("start", req.headers.get("authorization"), req.post_data))
        if srv["cycle"]: return J(route, 409, {"ok": False, "error": "Your miners are already working."})
        srv["cycle"] = {"s": now(), "e": now() + 1800}
        c = srv["cycle"]
        return J(route, 200, {"ok": True, "enabled": True, "seconds": 1800, "now": now(), "cycle": {"id": "c1", "startedAt": c["s"], "endsAt": c["e"], "secondsLeft": 1800, "ready": False, "pickaxe": 2}, "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/player/mining/collect" in u:
        srv["calls"].append(("collect",))
        c = srv["cycle"]
        if not c: return J(route, 409, {"ok": False, "error": "Start mining first."})
        if c["e"] > now(): return J(route, 409, {"ok": False, "error": "Your miners are still working."})
        srv["cycle"] = None; srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 41; m["copper"] += 18; m["iron"] += 7
        return J(route, 200, {"ok": True, "enabled": True, "now": now(), "collected": {"stone": 41, "copper": 18, "iron": 7, "crystal": 0}, "cycle": None, "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/player/mine" in u:
        srv["mines"] += 1; srv["v"] += 1
        return J(route, 200, {"ok": True, "drops": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0}, "bonus": {"multiplier": 1, "extra": {"stone": 0, "copper": 0, "iron": 0}, "todayExtra": 0, "dailyCap": 1000, "capped": False},
            "version": srv["v"], "miners": srv["p"]["miners"], "miningStats": srv["p"]["miningStats"]})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/shop/products" in u: return J(route, 200, {"ok": True, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": []})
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
    L = lambda: pg.evaluate("document.getElementById('smAutoLabel').textContent")
    cls = lambda: pg.evaluate("document.getElementById('smAuto').className")
    shot = lambda name: SHOTS and pg.screenshot(path=os.path.join(SHOTS, name))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(600)
    ok("server has cycles off: the existing Auto button is unchanged", L() == "Auto OFF" and "sm-cyc" not in cls())
    srv["enabled"] = True
    pg.evaluate("savoMinersWorld.cycleRefresh()"); pg.wait_for_timeout(400)
    ok("cycles on: the button becomes Start", L() == "Start" and "sm-cyc" in cls())
    ok("status read with the session", ("status", "Bearer TOKEN-A") in srv["calls"])
    shot("mining_cycle_1_start.png")
    mines_before = srv["mines"]
    pg.click("#smAuto"); pg.wait_for_timeout(1500)
    starts = [c for c in srv["calls"] if c[0] == "start"]
    ok("Start sends only the session", len(starts) == 1 and starts[0][1] == "Bearer TOKEN-A" and json.loads(starts[0][2]) == {})
    ok("countdown from 30:00", L() in ("30:00", "29:59", "29:58"))
    ok("no automatic mining actions in cycle mode", srv["mines"] == mines_before)
    shot("mining_cycle_2_running.png")
    pg.click("#smAuto"); pg.wait_for_timeout(400)
    ok("tapping early: still working, no collect request", not any(c[0] == "collect" for c in srv["calls"]) and "still working" in pg.evaluate("document.getElementById('smWorld').innerText"))
    # 30 minutes later (server clock).
    srv["skew"] = 1801
    pg.evaluate("savoMinersWorld.cycleRefresh()"); pg.wait_for_timeout(1200)
    ok("after 30 minutes: Collect, highlighted", L() == "Collect" and "sm-ready" in cls())
    shot("mining_cycle_3_ready.png")
    pg.click("#smAuto"); pg.wait_for_timeout(900)
    ok("Collect: one request, materials shown and added", [c[0] for c in srv["calls"]].count("collect") == 1 and "+41 stone" in pg.evaluate("document.getElementById('smWorld').innerText") and pg.evaluate("state.miners.stone") == 51)
    shot("mining_cycle_4_collected.png")
    pg.wait_for_timeout(600)
    ok("ready for a new cycle", L() == "Start")
    # Switching tabs keeps the cycle label (not Auto OFF).
    pg.click('[data-tab="city"]'); pg.click('[data-tab="miners"]'); pg.wait_for_timeout(1300)
    ok("tab switch keeps the cycle button", L() == "Start")
    ok("manual MINE still works", (pg.click("#smMine"), pg.wait_for_timeout(600), srv["mines"] == mines_before + 1)[2])
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
