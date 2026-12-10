"""SAVO LEGENDS kingdom home screen: first screen, every button opens its section, back returns home.
   python3 tests/browser/kingdom_home.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
P = {"level": 3, "xp": 40, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
     "chests": {"common": 2, "rare": 0, "epic": 0, "legendary": 0},
     "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
     "miners": {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 2, "pickaxeCount": 10},
     "miningStats": {"actions": 3, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"calls": []}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    srv["calls"].append(u)
    if "workers.dev/api/player/missions" in u:
        return J(route, 200, {"ok": True, "enabled": True, "day": "2026-12-07", "missions": [
            {"key": "mine_20", "title": "Mine 20", "progress": 20, "target": 20, "done": True, "claimed": False, "rewardLabel": "5 crystals"},
            {"key": "mine_100", "title": "Mine 100", "progress": 20, "target": 100, "done": False, "claimed": False, "rewardLabel": "1 chest"}]})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": P, "version": 5})
    if "workers.dev/api/wheel/status" in u: return J(route, 200, {"ok": True, "open": False})
    if "workers.dev/api/player/mining/cycle" in u: return J(route, 200, {"ok": True, "enabled": False})
    if "workers.dev/api/shop/products" in u: return J(route, 200, {"ok": True, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": [], "rankings": [], "top": [], "me": None})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
OVERLAP = """() => {
  const q = (s) => [...document.querySelectorAll(s)].map(e => ({ id: e.id || e.dataset.kg || e.className, r: e.getBoundingClientRect() }));
  const boxes = [...q('.kgTop > *:not(.kgSp)'), {id: 'logo', r: document.querySelector('.kgLogo').getBoundingClientRect()}, {id: 'left', r: document.querySelector('.kgLeft').getBoundingClientRect()},
                 ...q('.kgRight .kgCard'), ...q('.kgBottom .kgTile'), ...q('.kgChat')];
  const W = innerWidth, H = innerHeight, bad = [], out = [], small = [];
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i].r;
    if (a.left < -1 || a.top < -1 || a.right > W + 1 || a.bottom > H + 1) out.push(boxes[i].id);
    for (let j = i + 1; j < boxes.length; j++) { const b = boxes[j].r;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(boxes[i].id + ' x ' + boxes[j].id); }
  }
  for (const b of document.querySelectorAll('#kg button')) { const r = b.getBoundingClientRect(); if (r.width && (r.width < 40 || r.height < 34)) small.push(b.dataset.kg || b.id); }
  const clipped = [...document.querySelectorAll('.kgTile b, .kgTile small, .kgNav, .kgCard .t1')].filter(e => {
    const box = (e.closest('.kgTile') || e.closest('.kgCard') || e).getBoundingClientRect(), r = e.getBoundingClientRect();
    return e.scrollWidth > e.clientWidth + 1 || r.left < box.left - 1 || r.right > box.right + 1; }).map(e => e.textContent.trim());
  return { bad, out, small, clipped };
}"""
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2 if SHOTS else 1)
    pg = ctx.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(900)
    vis = lambda: pg.evaluate("!document.getElementById('kg').classList.contains('hidden')")
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').textContent")
    visible_section = lambda: pg.evaluate("[...document.querySelectorAll('section[id]')].filter(s => !s.classList.contains('hidden')).map(s => s.id)")
    ok("the kingdom is the first screen", vis() and pg.evaluate("document.body.classList.contains('kgOn')"))
    ok("guest: no invented balances or name", T("kgName") == "Guest" and T("kgSavoVal") == "—" and T("kgKlvVal") == "—")
    ok("all labels are in English", pg.evaluate("!/[áéíóúñ¡¿]|Inicio|Misiones|Cofres|Torneos|Ruleta|Logros/.test(document.getElementById('kg').innerText + document.getElementById('kgHome').innerText)"))
    ok("kingdom art is inside the page (works even when only index.html is served)", pg.evaluate("""(() => {
        const bg = getComputedStyle(document.querySelector('.kgBg')).backgroundImage, logo = getComputedStyle(document.querySelector('.kgLogoImg')).backgroundImage;
        const cards = [...document.querySelectorAll('.kgCard')].every(c => getComputedStyle(c).backgroundImage.startsWith('url("data:image/webp'));
        const icons = [...document.querySelectorAll('#kg .kgIc')].every(i => getComputedStyle(i).backgroundImage.startsWith('url("data:image/webp'));
        return bg.startsWith('url("data:image/webp') && logo.startsWith('url("data:image/webp') && cards && icons; })()"""))
    ok("no request for separate image files", not any("/assets/" in c for c in srv["calls"]))
    ok("no energy shown (not a game system yet)", pg.evaluate("!/energ/i.test(document.getElementById('kg').innerText)"))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(900)
    pg.evaluate("document.getElementById('savoBalance').textContent='3,069,081.119 SAVO'; document.getElementById('klvBalance').textContent='13,340.158 KLV'"); pg.wait_for_timeout(200)
    ok("signed in: wallet name, real level and XP", T("kgName") == "klv1x6…du7s" and T("kgLvl") == "Lv. 3" and pg.evaluate("document.getElementById('kgXpBar').style.width") == "40%")
    ok("balances come from the wallet lookup", T("kgSavoVal") == "3.06M" and T("kgKlvVal") == "13.34K", T("kgSavoVal") + " " + T("kgKlvVal"))
    ok("chests card shows the real chest count", T("kgChestsTxt") == "You have 2 chests")
    ok("missions badge counts missions ready to claim", T("kgMisBadge") == "1" and not pg.evaluate("document.getElementById('kgMisBadge').hidden"))
    SHOTS and pg.screenshot(path=os.path.join(SHOTS, "kingdom_390.png"))
    cases = [("missions", "rewards"), ("mining", "miners"), ("inventory", "inventory"), ("market", "market"),
             ("chests", "chests"), ("tournaments", "rewards"), ("craft", "miners"), ("upgrades", "heroes"), ("trade", "market"),
             ("achievements", "miners"), ("chat", "campfire")]
    # Battles opens a picker: Hero Battle goes to the battle section as before.
    pg.click('#kg [data-kg="battles"]'); pg.wait_for_timeout(200)
    ok("battles opens the battle picker", pg.evaluate("!document.getElementById('kgPick').classList.contains('hidden')"))
    pg.click('#kgPick [data-pick="hero"]'); pg.wait_for_timeout(250)
    opened = (not vis()) and "battle" in visible_section()
    pg.go_back(); pg.wait_for_timeout(250)
    ok("Hero Battle opens 'battle' and Back returns to the kingdom", opened and vis(), visible_section())
    for key, sec in cases:
        pg.click(f'#kg [data-kg="{key}"]'); pg.wait_for_timeout(250)
        opened = (not vis()) and sec in visible_section()
        pg.go_back(); pg.wait_for_timeout(250)
        ok(f"{key} opens '{sec}' and Back returns to the kingdom", opened and vis(), visible_section())
    for key, word in [("events", "events"), ("clan", "clans"), ("wheel", "wheel")]:
        pg.click(f'#kg [data-kg="{key}"]'); pg.wait_for_timeout(200)
        ok(f"{key}: stays home with an honest 'coming soon' message", vis() and word in T("kgToast").lower(), T("kgToast"))
    pg.click('#kg [data-kg="ranking"]'); pg.wait_for_timeout(300)
    ok("ranking opens the rankings sheet over the kingdom", vis() and pg.evaluate("!document.getElementById('rkSheet').classList.contains('hidden')"))
    pg.evaluate("window.savoRankings.close()")
    pg.click("#kgGear"); pg.wait_for_timeout(250)
    ok("settings opens the wallet panel", not vis())
    pg.click("#kgHome"); pg.wait_for_timeout(250)
    ok("Inicio button on the game screens returns to the kingdom", vis())
    pg.click('#kg [data-kg="market"]'); pg.wait_for_timeout(200)
    pg.click("#kgTabHome"); pg.wait_for_timeout(250)
    ok("Inicio in the tab bar returns to the kingdom", vis())
    pg.click('#kg [data-kg="mining"]'); pg.wait_for_timeout(400)
    ok("mining still works from the kingdom (mine screen shown)", pg.evaluate("!!document.getElementById('smWorld') && document.getElementById('smWorld').offsetParent !== null"))
    pg.go_back(); pg.wait_for_timeout(200)
    pg2 = ctx.new_page(); pg2.route("**/*", handle); pg2.goto("file://" + REPO + "/index.html#game"); pg2.wait_for_timeout(600)
    ok("a #game link opens the classic screens directly", pg2.evaluate("document.getElementById('kg').classList.contains('hidden')"))
    pg2.close()
    for (w, h) in [(320, 568), (360, 640), (375, 667), (390, 844), (430, 932), (844, 390), (1280, 720), (1440, 900), (1920, 1080)]:
        pg.set_viewport_size({"width": w, "height": h}); pg.wait_for_timeout(250)
        r = pg.evaluate(OVERLAP)
        ok(f"{w}x{h}: nothing overlaps or leaves the screen, buttons big enough", not r["bad"] and not r["out"] and not r["small"] and not r["clipped"], r)
        SHOTS and pg.screenshot(path=os.path.join(SHOTS, f"kingdom_{w}x{h}.png"))
    # A phone with a wider, bigger font (in-app browsers, accessibility text size)
    pg.set_viewport_size({"width": 375, "height": 812}); pg.wait_for_timeout(150)
    pg.add_style_tag(content=".kgTile b,.kgTile small{font-family:'DejaVu Sans',Verdana,sans-serif!important;letter-spacing:.4px!important}")
    pg.evaluate("window.savoKingdom.fitLabels()"); pg.wait_for_timeout(100)
    r = pg.evaluate(OVERLAP)
    ok("wide phone font: all five bottom labels still fit (Achievements included)", not r["clipped"] and not r["out"], r)
    SHOTS and pg.screenshot(path=os.path.join(SHOTS, "kingdom_widefont.png"))
    ok("no page errors", not errs, errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
