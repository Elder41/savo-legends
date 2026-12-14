"""SAVO Fighting Legends entry from the home page (owner approval 2026-12-14, test branch only):
the left menu has "Fighting" just above Shop, and Battles -> "Choose a battle" lists SAVO Fighting
Legends; both open fighting.html. The menu (10 buttons) never covers the game cards or the top bar
on 13 screen sizes. The game says
FREE TO PLAY · NO REWARDS and no longer PROTOTYPE. No wallet, payments or rewards are involved.
   python3 tests/browser/fighting_entry.py <repo folder> [screenshot folder]"""
import sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
def route(r, q): return r.continue_() if q.url.startswith("file://") else r.abort()
with sync_playwright() as p:
    b = p.chromium.launch()
    for label, w, h in [("phone", 390, 844), ("landscape", 844, 390), ("laptop", 1366, 700)]:
        pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=2 if SHOTS else 1)
        pg.route("**/*", route); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(700)
        pg.click('#kg .kgNav[data-kg="battles"]'); pg.wait_for_timeout(300)
        btn = pg.locator('#kgPick [data-pick="fighting"]')
        ok(f"[{label}] Battles lists Hero Battle, SAVO Fighting Legends and Swamp Defense",
           btn.is_visible() and pg.locator('#kgPick [data-pick="hero"]').is_visible() and pg.locator('#kgPick [data-pick="swamp"]').is_visible())
        ok(f"[{label}] the button says free to play, no rewards", "SAVO Fighting Legends" in btn.inner_text() and "free to play, no rewards" in btn.inner_text())
        box = btn.bounding_box()
        ok(f"[{label}] the button is fully on screen and at least 44 px tall", box and box["y"] >= 0 and box["y"] + box["height"] <= h and box["height"] >= 44)
        if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f"fighting_entry_{label}.png"))
        btn.click(); pg.wait_for_load_state(); pg.wait_for_timeout(900)
        ok(f"[{label}] it opens fighting.html", pg.url.endswith("/fighting.html"))
        small = pg.locator("#select .logo small").inner_text()
        ok(f"[{label}] the game shows FREE TO PLAY · NO REWARDS, not PROTOTYPE", small == "FREE TO PLAY · NO REWARDS" and "PROTOTYPE" not in pg.locator("body").inner_text().upper())
        ok(f"[{label}] no page errors", not errs)
        if errs: print(errs)
        pg.close()
    # The left menu: Fighting just above Shop, opens the game.
    pg = b.new_page(viewport={"width": 390, "height": 844}); pg.route("**/*", route)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(700)
    labels = pg.evaluate("[...document.querySelectorAll('#kg .kgLeft .kgNav')].map(b => b.innerText.replace(/[^A-Za-z]/g, ''))")
    ok("menu order: ... Ranking, Fighting, Shop", labels[-3:] == ["Ranking", "Fighting", "Shop"] and len(labels) == 10)
    pg.click('#kg .kgNav[data-kg="fighting"]'); pg.wait_for_load_state(); pg.wait_for_timeout(700)
    ok("menu Fighting opens fighting.html", pg.url.endswith("/fighting.html"))
    ok("menu: no page errors", not errs)
    pg.close()
    # The menu fits: every shown button on screen, at least 34px tall, nothing it covers. Owner choice A (2026-12-14):
    # on screens too short for 10 buttons (iPhone SE, phones in landscape) Home is hidden, the other 9 stay.
    JS = """() => { const r = e => e.getBoundingClientRect(); const L = r(document.querySelector('#kg .kgLeft'));
      const vis = [...document.querySelectorAll('#kg .kgLeft .kgNav')].filter(e => e.offsetParent !== null), items = vis.map(r);
      const others = [...document.querySelectorAll('#kg .kgCard, #kg .kgTile, #kg .kgTop, #kg .kgCoin, #kg .kgPlayer')].filter(e => e.offsetParent !== null);
      const hit = others.filter(e => { const b = r(e); return b.width > 0 && !(b.right <= L.left || b.left >= L.right || b.bottom <= L.top || b.top >= L.bottom); });
      return { fits: items.every(b => b.top >= 0 && b.bottom <= innerHeight && b.height >= 33.5), hits: hit.length, shown: vis.map(e => e.dataset.kg) }; }"""
    for name, w, h in [("SE", 320, 568), ("mini", 375, 667), ("iPhone", 390, 844), ("Pro Max", 430, 932), ("Android", 412, 915), ("short", 390, 700),
                       ("landscape", 844, 390), ("landscape big", 932, 430), ("tablet", 768, 1024), ("laptop 640", 1280, 640), ("laptop", 1366, 700), ("laptop 900", 1440, 900), ("desktop", 1920, 1080)]:
        pg = b.new_page(viewport={"width": w, "height": h}); pg.route("**/*", route)
        pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(500)
        d = pg.evaluate(JS)
        short = name in ("SE", "landscape")
        want = ["missions", "mining", "battles", "inventory", "market", "events", "ranking", "fighting", "shop"]
        ok(f"[{name} {w}x{h}] " + ("Home hidden, the other 9" if short else "all 10") + " menu buttons on screen (34px+), covering no card or top bar",
           d["fits"] and d["hits"] == 0 and d["shown"] == (want if short else ["home"] + want))
        if not (d["fits"] and d["hits"] == 0): print("   ", d)
        pg.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
