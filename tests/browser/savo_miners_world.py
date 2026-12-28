# SAVO MINERS world (Phase 2): new mine + map, wired to the existing mining button.
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P(**m):
    base = {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 10}; base.update(m)
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": base, "miningStats": {"actions": 3, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(), "mines": 0, "fail_next": False}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/mine" in u:
        srv["mines"] += 1
        if srv["fail_next"]:
            srv["fail_next"] = False
            return J(route, 500, {"ok": False, "error": "Mining failed on the server."})
        srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 2; m["copper"] += 1
        st = srv["p"]["miningStats"]; st["actions"] += 1; st["total"] += 5
        return J(route, 200, {"ok": True, "drops": {"stone": 4, "copper": 1, "iron": 0, "crystal": 0},
            "bonus": {"multiplier": 2.04, "extra": {"stone": 2, "copper": 0, "iron": 0}, "todayExtra": 2 * srv["mines"], "dailyCap": 1000, "capped": False},
            "version": srv["v"], "miners": m, "miningStats": st})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/shop/products" in u: return J(route, 200, {"ok": True, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": []})
    return route.continue_() if u.startswith("file://") else route.abort()
CHECK = """() => {
  const root = document.getElementById('smWorld'); const R = root.getBoundingClientRect();
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.sm-hide'); };
  const items = [...root.querySelectorAll('button')].filter(vis).map(e => ({n: e.id || e.textContent.trim().slice(0,20), r: e.getBoundingClientRect()}));
  for (const id of ['smPanel','smCard','smTopMine','smTopMap']) { const e = document.getElementById(id); if (e && vis(e)) items.push({n: id, r: e.getBoundingClientRect(), box: true}); }
  const bad = [];
  for (let i = 0; i < items.length; i++) for (let j = i+1; j < items.length; j++) {
    const a = items[i].r, b = items[j].r;
    const inside = (x,y) => x.left >= y.left-1 && x.right <= y.right+1 && x.top >= y.top-1 && x.bottom <= y.bottom+1;
    const ow = Math.min(a.right,b.right) - Math.max(a.left,b.left), oh = Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top);
    if (ow > 1 && oh > 1 && !inside(a,b) && !inside(b,a)) bad.push(items[i].n + ' x ' + items[j].n);
  }
  const out = items.filter(x => x.r.left < R.left-1 || x.r.right > R.right+1 || x.r.top < R.top-1 || x.r.bottom > R.bottom+1).map(x => x.n);
  const small = items.filter(x => !x.box && (x.r.width < 44 || x.r.height < 44)).map(x => x.n);
  return {w: Math.round(R.width), h: Math.round(R.height), bad, out, small};
}"""
res = []
def ok(n, c, extra=""):
    res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + ("" if c or not extra else "  [" + str(extra) + "]"))
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 390, "height": 844}); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(700)
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(300)
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').textContent")
    vis = lambda i: pg.evaluate(f"(()=>{{const e=document.getElementById('{i}');return !!e && !e.classList.contains('sm-hide') && !e.closest('.sm-hide') && e.getBoundingClientRect().width>0}})()")
    ok("world shows the mine first, Blue Stone Mine", vis("smMineLayer") and T("smCaveName") == "Blue Stone Mine" and pg.evaluate("!!document.querySelector('#smMineLayer svg')"))
    ok("classic controls are still there (old mine button, forge)", vis("mineButton") and vis("forgeButton"))
    pg.click("#smMine"); pg.wait_for_timeout(400)
    ok("signed out: MINE shows the sign-in message, no server call", "Sign in" in T("smToast") and srv["mines"] == 0)
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(500)
    ok("HUD reads the server progress", T("smStone") == "10" and T("smCrystals") == "5" and T("smMult") == "×2.04" and "Lv 2" in T("smPickLv") and T("smPickCount") == "10" and T("smPickName") == "Silver")
    pg.click("#smMine"); pg.wait_for_timeout(700)
    ok("MINE goes through the existing mining call once", srv["mines"] == 1)
    fxt = pg.evaluate("document.getElementById('smFx').innerText")
    pg.wait_for_timeout(450); fxt += " | " + pg.evaluate("document.getElementById('smFx').innerText")
    ok("result shown beside the miner: find cards (with the bonus) and updated resources", "Stone +4" in fxt and "+2 bonus" in fxt and T("smStone") == "12", fxt.replace("\n", " "))
    ok("game state updated only by the existing code", pg.evaluate("state.miners.stone") == 12 and pg.evaluate("state.miningStats.actions") == 4)
    # Auto mine
    pg.click("#smAuto"); pg.wait_for_timeout(4300)
    n_auto = srv["mines"]
    ok("Auto mine mines about every 2 s", 3 <= n_auto <= 5 and pg.get_attribute("#smAuto", "aria-pressed") == "true", n_auto)
    pg.click('[data-tab="city"]'); pg.wait_for_timeout(2600)
    ok("leaving the tab stops Auto mine", srv["mines"] == n_auto and pg.get_attribute("#smAuto", "aria-pressed") == "false")
    pg.click('[data-tab="miners"]'); pg.wait_for_timeout(300)
    srv["fail_next"] = True
    pg.click("#smAuto"); pg.wait_for_timeout(2600)
    ok("an error stops Auto mine and is shown", pg.get_attribute("#smAuto", "aria-pressed") == "false" and "failed" in T("smToast").lower(), T("smToast"))
    # Map
    pg.click("#smBtnMap"); pg.wait_for_timeout(300)
    ok("map shows 4 caves and hides the mine controls", vis("smMapLayer") and pg.evaluate("document.querySelectorAll('.sm-node').length") == 4 and not vis("smControls"))
    ok("current cave selected and lit", pg.get_attribute("#smCave0", "aria-pressed") == "true" and "You are here" in T("smCardTag") and "Enter Blue Stone Mine" in T("smEnter"))
    for i, name, req in [(1, "Ruby Depths", "level 5"), (2, "Amethyst Cavern", "level 10 and the Gold"), (3, "Gold Temple", "level 20 and the Diamond")]:
        pg.click(f"#smCave{i}"); pg.wait_for_timeout(150)
        ok(f"{name}: requirement, Locked, preview button", T("smCardName") == name and req in T("smCardReq") and T("smCardTag") == "Locked" and T("smEnter") == "Preview " + name and pg.get_attribute(f"#smCave{i}", "aria-pressed") == "true")
    before = srv["mines"]
    pg.click("#smCave1"); pg.click("#smEnter"); pg.wait_for_timeout(300)
    sky = pg.evaluate("document.querySelector('#smSky stop').getAttribute('stop-color')")
    ok("Ruby Depths preview: red ambience, MINE disabled, no server call", sky == "#140820" and pg.is_disabled("#smMine") and pg.is_disabled("#smAuto") and srv["mines"] == before and "is locked" in T("smToast"))
    skies = []
    for i in range(4):
        pg.evaluate(f"savoMinersWorld.enterCave({i})"); skies.append(pg.evaluate("document.querySelector('#smSky stop').getAttribute('stop-color')"))
    ok("four different cave ambiences", len(set(skies)) == 4, skies)
    pg.evaluate("savoMinersWorld.enterCave(0)")
    ok("back in Blue Stone Mine, MINE enabled", not pg.is_disabled("#smMine"))
    # phone sizes, both views
    for w, h in [(360, 640), (375, 667), (390, 844), (412, 915), (430, 932)]:
        pg.set_viewport_size({"width": w, "height": h}); pg.wait_for_timeout(250)
        pg.evaluate("document.getElementById('smWorld').scrollIntoView()")
        pg.evaluate("savoMinersWorld.setView('mine')"); pg.wait_for_timeout(150); m = pg.evaluate(CHECK)
        pg.evaluate("savoMinersWorld.setView('map')"); pg.wait_for_timeout(150); mp = pg.evaluate(CHECK)
        ok(f"{w}x{h}: no overlaps, nothing outside, buttons >= 44 px (mine + map)", not (m["bad"] or m["out"] or m["small"] or mp["bad"] or mp["out"] or mp["small"]), {"mine": m, "map": mp})
    ok("no page errors", not errs, errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
