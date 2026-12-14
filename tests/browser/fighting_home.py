"""SAVO Fighting Legends: a way home (owner approval 2026-12-14, test branch only). The team select has "← Home" fixed at the
top left, always in view (also after scrolling), covering nothing; the pause menu has "🏠 Home". Both open the SAVO Legends
home page, also from the turned game of "Rotate screen" (the whole page goes home, not only the frame). In the fight the
top-left button is hidden, so it cannot be tapped by accident. Nothing about wallets, payments or rewards is involved.
   python3 tests/browser/fighting_home.py <repo folder> [screenshot folder]"""
import sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
URL = "file://" + REPO + "/fighting.html"
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
def route(r, q): return r.continue_() if q.url.startswith("file://") else r.abort()
GEO = """(() => { const r = e => e.getBoundingClientRect(), h = document.getElementById('homeSel'), H = r(h);
  const others = [...document.querySelectorAll('#select .logo > *, #select .hint, #select .card, #select .row > *, #genBtn')].filter(e => r(e).width > 0);
  const hit = others.filter(e => { const b = r(e); return !(b.right <= H.left || b.left >= H.right || b.bottom <= H.top || b.top >= H.bottom); }).map(e => e.id || e.className || e.tagName);
  const top = document.elementFromPoint(H.left + H.width / 2, H.top + H.height / 2);
  return { box: [H.left, H.top, H.width, H.height], hit, onTop: !!top && !!top.closest('#homeSel'), seen: h.offsetParent !== null }; })()"""

with sync_playwright() as p:
    b = p.chromium.launch()
    for name, w, h in [("SE", 667, 375), ("iPhone", 844, 390), ("Pro Max", 932, 430), ("tablet", 1024, 768), ("laptop", 1366, 700)]:
        pg = b.new_page(viewport={"width": w, "height": h}); pg.route("**/*", route)
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(URL); pg.wait_for_timeout(700)
        d = pg.evaluate(GEO); x, y, bw, bh = d["box"]
        ok(f"[{name}] team select: '← Home' at the top left, on screen, 36 px+ tall, covering nothing {d}",
           d["seen"] and d["onTop"] and not d["hit"] and x >= 0 and y >= 0 and x < 40 and y < 40 and bh >= 36 and pg.inner_text("#homeSel").strip() == "← Home")
        pg.evaluate("document.getElementById('select').scrollTop = 9999"); pg.wait_for_timeout(150)
        d2 = pg.evaluate(GEO)
        ok(f"[{name}] after scrolling the team select it stays in the same place", d2["onTop"] and [round(v) for v in d2["box"]] == [round(v) for v in d["box"]])
        if name == "SE":
            pg.click("#homeSel"); pg.wait_for_load_state(); pg.wait_for_timeout(300)
            ok("[SE] '← Home' opens the SAVO Legends home page", pg.url.endswith("/index.html"))
            pg.goto(URL); pg.wait_for_timeout(700)
        for i in "KBJTL": pg.click(f'.card[data-id="{i}"]')
        pg.click("#fightBtn"); pg.wait_for_timeout(1500)
        ok(f"[{name}] in the fight the top-left Home is hidden", not pg.is_visible("#homeSel"))
        pg.click("#pauseBtn"); pg.wait_for_timeout(300)
        hb = pg.locator("#homeBtn").bounding_box()
        ok(f"[{name}] the pause menu has '🏠 Home', fully on screen", pg.is_visible("#homeBtn") and "Home" in pg.inner_text("#homeBtn") and hb["x"] >= 0 and hb["x"] + hb["width"] <= w and hb["y"] + hb["height"] <= h)
        if SHOTS and name == "iPhone": pg.screenshot(path=os.path.join(SHOTS, "home_pause.png"))
        pg.click("#homeBtn"); pg.wait_for_load_state(); pg.wait_for_timeout(300)
        ok(f"[{name}] pause '🏠 Home' opens the SAVO Legends home page", pg.url.endswith("/index.html"))
        ok(f"[{name}] no page errors", not errs)
        pg.close()

    # the turned game (Rotate screen): Home leaves the frame and opens the home page upright
    W, H = 390, 844
    for which in ("homeSel", "homeBtn"):
        pg = b.new_page(viewport={"width": W, "height": H}); pg.route("**/*", route)
        pg.goto(URL); pg.wait_for_timeout(600); pg.click("#rotBtn"); pg.wait_for_timeout(1500); f = pg.frames[1]
        def tap(sel):
            x, y = f.evaluate(f"(() => {{ const r = document.querySelector('{sel}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }})()")
            pg.mouse.click(W - y, x)
        if which == "homeBtn":
            for i in "KBJTL": tap(f'.card[data-id="{i}"]'); pg.wait_for_timeout(50)
            tap("#fightBtn"); pg.wait_for_timeout(1500); tap("#pauseBtn"); pg.wait_for_timeout(300)
        tap("#" + which); pg.wait_for_load_state(); pg.wait_for_timeout(500)
        ok(f"[Rotate screen] {'← Home' if which == 'homeSel' else 'pause 🏠 Home'} opens the home page in the whole window, upright",
           pg.url.endswith("/index.html") and pg.evaluate("!document.getElementById('rotFrame')"))
        pg.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
