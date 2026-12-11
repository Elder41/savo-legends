"""Auto mine button next to mining cycles, with a mocked server.
   python3 tests/browser/auto_mine.py <repo folder> [screenshot folder]"""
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
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3 if SHOTS else 1)
    pg = ctx.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(800)
    E = lambda js: pg.evaluate(js)
    pill_vis = lambda: E("getComputedStyle(document.getElementById('smAutoMine')).display") != "none"
    pressed = lambda: pg.get_attribute("#smAutoMine", "aria-pressed")
    walking = lambda: E("document.getElementById('smWorld').classList.contains('sm-auto')")
    L = lambda: E("document.getElementById('smAutoLabel').textContent")
    shot = lambda name: SHOTS and pg.screenshot(path=os.path.join(SHOTS, name))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(600)
    ok("cycles off: no extra button, round button is Auto", not pill_vis() and L() == "Auto OFF")
    srv["enabled"] = True
    E("savoMinersWorld.cycleRefresh()"); pg.wait_for_timeout(500)
    ok("cycles on: Auto mine button shows, round button is Start", pill_vis() and L() == "Start" and pressed() == "false" and E("document.getElementById('smAutoMineLabel').textContent") == "Auto mine")
    ok("miner is not walking yet", not walking())
    shot("auto_off.png")
    m0 = srv["mines"]
    pg.click("#smAutoMine"); pg.wait_for_timeout(5300)
    n = srv["mines"] - m0
    ok("Auto mine mines about every 2 s", 3 <= n <= 5, n)
    ok("button says ON and the miner walks", pressed() == "true" and walking() and E("document.getElementById('smAutoMineLabel').textContent") == "Stop")
    spots = set()
    for _ in range(8):
        spots.add(E("document.getElementById('smWalk').style.transform")); pg.wait_for_timeout(1000)
    ok("miner walks to different spots in the cave", len(spots - {""}) >= 2, spots)
    big = pg.wait_for_selector("#smWorld .sm-find", timeout=3000, state="attached")
    ok("big reward card shows what he found", big is not None and big.inner_text().strip() == "Stone +1", big and big.inner_text())
    shot("auto_drop.png"); SHOTS and pg.locator("#smWorld").screenshot(path=os.path.join(SHOTS, "world_drop.png"))
    ok("round button still shows the cycle", L() == "Start")
    shot("auto_on.png")
    pg.click("#smAuto"); pg.wait_for_timeout(600)
    ok("starting a cycle keeps Auto mine on", any(c[0] == "start" for c in srv["calls"]) and pressed() == "true" and ":" in L())
    m1 = srv["mines"]; pg.wait_for_timeout(2200)
    ok("Auto mine keeps mining while the cycle runs", srv["mines"] > m1)
    E("savoMinersWorld.cycleRefresh()"); pg.wait_for_timeout(400)
    ok("a cycle refresh does not stop Auto mine", pressed() == "true")
    pg.click("#smAutoMine"); pg.wait_for_timeout(300)
    m2 = srv["mines"]; pg.wait_for_timeout(2300)
    ok("tap again stops it: no more mining, miner goes back to the rock", srv["mines"] == m2 and pressed() == "false" and not walking() and E("document.getElementById('smWalk').style.transform") == "translateX(0px)")
    pg.click("#smAutoMine"); pg.wait_for_timeout(500)
    pg.click('[data-tab="city"]'); pg.wait_for_timeout(300)
    m3 = srv["mines"]; pg.wait_for_timeout(2300)
    ok("leaving the mine stops Auto mine", srv["mines"] == m3 and pressed() == "false" and not walking())
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(500)
    ok("buttons don't overlap", E("""(() => { const a = document.getElementById('smAutoMine').getBoundingClientRect(), c = document.getElementById('smControls').getBoundingClientRect(), p = document.getElementById('smPanel').getBoundingClientRect();
        return a.bottom <= c.top + 22 && a.top >= p.bottom - 1; })()"""))
    ok("no page errors", not errs, errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
