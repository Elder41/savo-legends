"""SAVO MINERS mine v2 (new art): the vein breaks, ore flies to the cart and counters change ONLY
for a mining action the (mocked) server confirmed. Errors, rate limits and a lost connection show
nothing and change nothing.
   python3 tests/browser/mine_v2.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P():
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 0},
            "miningStats": {"actions": 3, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(), "mode": "ok", "mines": 0}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/mine" in u:
        srv["mines"] += 1
        mode = srv["mode"]
        if mode == "offline": return route.abort("internetdisconnected")
        if mode == "error": return J(route, 500, {"ok": False, "error": "Server error."})
        if mode == "limit": return J(route, 429, {"ok": False, "limitReached": True, "error": "Daily mining limit reached."})
        srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 3; m["copper"] += 2; m["iron"] += 1
        return J(route, 200, {"ok": True, "drops": {"stone": 3, "copper": 2, "iron": 1, "crystal": 0},
            "bonus": {"multiplier": 1, "extra": {"stone": 0, "copper": 0, "iron": 0}, "todayExtra": 0, "dailyCap": 1000, "capped": False},
            "version": srv["v"], "miners": m, "miningStats": srv["p"]["miningStats"]})
    if "workers.dev/api/player/mining/cycle" in u: return J(route, 200, {"ok": True, "enabled": False})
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
    shot = lambda name: SHOTS and pg.locator("#smWorld").screenshot(path=os.path.join(SHOTS, name))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(600)

    # --- the new art is there, with the ids the walking and Auto mine code rely on
    ok("new miner: yellow hard hat, lamp, orange vest", E("!!document.querySelector('#smWorld [fill=\"url(#smHat)\"]') && !!document.querySelector('#smWorld [fill=\"url(#smLamp)\"]') && document.querySelectorAll('#smWorld [fill=\"url(#smVest)\"]').length >= 2"))
    ok("mine: timber frame, carts on rails, crystal vein", E("!!document.getElementById('smCartFront') && !!document.querySelector('#smWorld .sm-cartloop') && !!document.getElementById('smCluster')"))
    ok("walking ids kept (smWalk, smFace, sm-tool, sm-rock, smCrack)", E("['smWalk','smFace','smCrack'].every(i => document.getElementById(i)) && !!document.querySelector('#smWorld .sm-tool') && !!document.querySelector('#smWorld .sm-rock')"))
    stone = lambda: E("document.getElementById('smStone').textContent")
    fill = lambda: E("document.getElementById('smCartOre').style.getPropertyValue('--fill') || '0'")
    effects_now = lambda: E("document.querySelectorAll('#smWorld .sm-ore, #smWorld .sm-shard, #smWorld .sm-boom').length")
    shot("v2_idle.png")

    # --- a confirmed dig: vein breaks, ore flies, cart fills, counter = server
    s0 = stone()
    pg.click("#smMine"); pg.wait_for_timeout(250)
    ok("confirmed dig: shards, boom and ore appear", effects_now() > 0, effects_now())
    ok("confirmed dig: the vein breaks", E("document.getElementById('smWorld').classList.contains('sm-break')"))
    shot("v2_hit.png")
    pg.wait_for_timeout(1200)
    ok("counter shows the server's inventory", stone() == str(srv["p"]["miners"]["stone"]), (s0, stone()))
    ok("cart got one load", fill() == "0.2", fill())

    # --- failures: nothing appears, nothing changes
    for mode, label in (("error", "server error"), ("limit", "daily limit (429)"), ("offline", "connection lost")):
        srv["mode"] = mode
        before_stone, before_fill, before_mines = stone(), fill(), srv["mines"]
        pg.wait_for_timeout(600)
        pg.click("#smMine"); pg.wait_for_timeout(1500)
        ok(label + ": request was made", srv["mines"] == before_mines + 1)
        ok(label + ": no ore, no shards, no break", effects_now() == 0 and not E("document.getElementById('smWorld').classList.contains('sm-break')"), effects_now())
        ok(label + ": counters and cart unchanged", stone() == before_stone and fill() == before_fill, (before_stone, stone(), before_fill, fill()))
        if mode == "limit": ok("daily limit: the player sees the real reason", "Daily mining limit" in E("document.getElementById('mineLog').textContent"), E("document.getElementById('mineLog').textContent"))
    shot("v2_offline.png")

    # --- back online: five confirmed digs fill the cart and it rolls out and comes back empty
    srv["mode"] = "ok"
    for _ in range(4):
        pg.wait_for_timeout(700); pg.click("#smMine"); pg.wait_for_timeout(1300)
    ok("cart full after five confirmed digs", fill() == "1", fill())
    pg.wait_for_timeout(600)
    ok("full cart rolls out", E("document.getElementById('smWorld').classList.contains('sm-cartgo')"))
    shot("v2_cartgo.png")
    pg.wait_for_timeout(1500)
    ok("cart comes back empty", fill() == "0" and not E("document.getElementById('smWorld').classList.contains('sm-cartgo')"), fill())
    ok("counter still equals the server", stone() == str(srv["p"]["miners"]["stone"]))

    # --- reduced motion: no flying ore, the cart still fills
    ctx2 = b.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    pg2 = ctx2.new_page(); pg2.route("**/*", handle); pg2.add_init_script("localStorage.clear();")
    pg2.goto("file://" + REPO + "/index.html#game"); pg2.wait_for_timeout(800)
    pg2.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg2.wait_for_timeout(800)
    pg2.click('[data-tab="miners"]'); pg2.wait_for_timeout(600)
    pg2.click("#smMine"); pg2.wait_for_timeout(300)
    ok("reduced motion: no flying ore", pg2.evaluate("document.querySelectorAll('#smWorld .sm-ore').length") == 0)
    ok("reduced motion: cart still fills", pg2.evaluate("document.getElementById('smCartOre').style.getPropertyValue('--fill')") == "0.2")
    ok("no page errors", not errs, errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
