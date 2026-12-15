"""SAVO LEGENDS Guide (owner approval 2026-12-15, test branch only): a "?" button in the top bar (phones: next to the mail; wide screens: after the player, so the coins keep their place)
opens a guide with one line for each part of the kingdom, in English or Spanish (the choice is kept). Tapping a line
closes the guide and opens that part. The button never covers or pushes off another top-bar button, and the guide sits
above everything (also the chat button). It changes no price, reward, payment or economy.
   python3 tests/browser/kingdom_guide.py <repo folder> [screenshot folder]"""
import sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
URL = "file://" + REPO + "/index.html"
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
def route(r, q): return r.continue_() if q.url.startswith("file://") else r.abort()
TOP = """() => { const r = e => e.getBoundingClientRect();
  const items = [...document.querySelectorAll('#kg .kgTop > *')].filter(e => r(e).width > 0 && getComputedStyle(e).display !== 'none');
  const hits = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) { const a = r(items[i]), b = r(items[j]);
    if (a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5) hits.push((items[i].id || items[i].className) + '/' + (items[j].id || items[j].className)); }
  const off = items.filter(e => { const b = r(e); return b.left < -0.5 || b.right > innerWidth + 0.5 || b.top < -0.5; }).map(e => e.id || e.className);
  const h = r(document.getElementById('kgHelp')), m = r(document.getElementById('kgMail')), pl = r(document.getElementById('kgPlayer'));
  const logo = r(document.querySelector('#kg .kgLogo'));
  const logoHit = h.left < logo.right && h.right > logo.left && h.top < logo.bottom && h.bottom > logo.top;
  const portrait = innerHeight > innerWidth;
  const placed = portrait ? Math.abs(h.top - m.top) < 2 && m.left - h.right >= 0 && m.left - h.right < 12      // phones: next to the mail
                          : Math.abs(h.top + h.height / 2 - (pl.top + pl.height / 2)) < 8 && h.left - pl.right >= 0 && h.left - pl.right < 12;   // wide: after the player
  return { hits, off, logoHit, help: [h.left, h.top, h.width, h.height], placed }; }"""
SECTIONS = ["fighting", "battles", "swamp", "crystals", "missions", "mining", "inventory", "market", "events", "ranking", "shop",
            "chests", "tournaments", "wheel", "craft", "upgrades", "trade", "clan", "achievements", "chat"]

with sync_playwright() as p:
    b = p.chromium.launch()
    for name, w, h in [("SE", 320, 568), ("mini", 375, 667), ("iPhone", 390, 844), ("Pro Max", 430, 932), ("Android", 412, 915),
                       ("landscape", 844, 390), ("tablet", 768, 1024), ("laptop 1024", 1024, 640), ("laptop 1280", 1280, 720), ("laptop", 1366, 700), ("desktop", 1920, 1080)]:
        pg = b.new_page(viewport={"width": w, "height": h}, device_scale_factor=2 if SHOTS else 1); pg.route("**/*", route)
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(URL); pg.wait_for_timeout(700)
        pg.evaluate("localStorage.removeItem('savoGuideLang')")
        d = pg.evaluate(TOP)
        ok(f"[{name}] '?' Guide button in place (phones: next to the mail; wide: after the player), 40px+, off the logo, nothing in the top bar overlaps or leaves the screen",
           not d["hits"] and not d["off"] and not d["logoHit"] and d["placed"] and d["help"][2] >= 40 and d["help"][3] >= 40, d)
        pg.click("#kgHelp"); pg.wait_for_timeout(200)
        g = pg.evaluate("""(() => { const c = document.getElementById('kgGuideCard').getBoundingClientRect(), chat = document.querySelector('#kg .kgChat').getBoundingClientRect();
          const at = document.elementFromPoint(chat.left + chat.width / 2, chat.top + chat.height / 2);
          return { open: !document.getElementById('kgGuide').classList.contains('hidden'), rows: [...document.querySelectorAll('#kgGuide .kgGuideRow')].map(e => e.dataset.kg),
            inside: c.left >= 0 && c.top >= 0 && c.right <= innerWidth + 0.5 && c.bottom <= innerHeight + 0.5, chatCovered: !!at && !!at.closest('#kgGuide'),
            title: document.getElementById('kgGuideT').textContent }; })()""")
        ok(f"[{name}] the guide opens on screen, above the chat button, with a line for every part", g["open"] and g["inside"] and g["chatCovered"] and g["rows"] == SECTIONS, g)
        if SHOTS and name in ("iPhone", "landscape"): pg.screenshot(path=os.path.join(SHOTS, f"guide_{name}.png"))
        pg.locator("#kgGuideX").scroll_into_view_if_needed()
        x = pg.locator("#kgGuideX").bounding_box()
        ok(f"[{name}] Close can be reached by scrolling the guide and is 44px+", x and x["height"] >= 44 and x["y"] >= 0 and x["y"] + x["height"] <= h + 0.5)
        tooSmall = pg.evaluate("[...document.querySelectorAll('#kgGuide .kgGuideRow, #kgGuide [data-lang]')].filter(e => e.getBoundingClientRect().height < 36).length")
        ok(f"[{name}] every row and language button is finger-sized", tooSmall == 0)
        pg.click("#kgGuideX"); pg.wait_for_timeout(100)
        ok(f"[{name}] Close closes it", pg.evaluate("document.getElementById('kgGuide').classList.contains('hidden')"))
        ok(f"[{name}] no page errors", not errs, errs)
        pg.close()

    pg = b.new_page(viewport={"width": 390, "height": 844}); pg.route("**/*", route)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL); pg.wait_for_timeout(700); pg.evaluate("localStorage.removeItem('savoGuideLang')"); pg.reload(); pg.wait_for_timeout(700)
    pg.click("#kgHelp"); pg.wait_for_timeout(150)
    ok("English by default (browser in English)", pg.inner_text("#kgGuideT") == "SAVO LEGENDS Guide" and "Free, no wallet needed" in pg.inner_text("#kgGuide"))
    pg.click('#kgGuide [data-lang="es"]'); pg.wait_for_timeout(100)
    t = pg.inner_text("#kgGuide")
    ok("Español switches every text", pg.inner_text("#kgGuideT") == "Guía de SAVO LEGENDS" and "Gratis y sin wallet" in t and "Cerrar" in t and "Próximamente" in t and "Free, no wallet" not in t)
    ok("the guide stays open after switching language", pg.evaluate("!document.getElementById('kgGuide').classList.contains('hidden')"))
    pg.keyboard.press("Escape"); pg.wait_for_timeout(100)
    ok("Escape closes it", pg.evaluate("document.getElementById('kgGuide').classList.contains('hidden')"))
    pg.reload(); pg.wait_for_timeout(700); pg.click("#kgHelp"); pg.wait_for_timeout(150)
    ok("the language choice is kept on the next visit", pg.inner_text("#kgGuideT") == "Guía de SAVO LEGENDS")
    pg.mouse.click(5, 5); pg.wait_for_timeout(100)
    ok("tapping outside the card closes it", pg.evaluate("document.getElementById('kgGuide').classList.contains('hidden')"))
    ok("the guide never asks for a recovery phrase: it warns about it", "nunca te pide tu frase de recuperación" in pg.evaluate("document.getElementById('kgGuideCard').innerText"))

    # Each line closes the guide and opens that part, exactly like the kingdom's own button.
    checks = {
        "battles": "!document.getElementById('kgPick').classList.contains('hidden')",
        "mining": "!document.getElementById('miners').classList.contains('hidden')",
        "inventory": "!document.getElementById('inventory').classList.contains('hidden')",
        "market": "!document.getElementById('market').classList.contains('hidden')",
        "shop": "!document.getElementById('shop').classList.contains('hidden')",
        "chests": "!document.getElementById('chests').classList.contains('hidden')",
        "missions": "!document.getElementById('rewards').classList.contains('hidden')",
        "events": "document.getElementById('kgToast').textContent.includes('coming soon')",
        "clan": "document.getElementById('kgToast').textContent.includes('coming soon')",
    }
    for key, js in checks.items():
        pg.goto(URL); pg.wait_for_timeout(600)
        pg.click("#kgHelp"); pg.wait_for_timeout(120)
        pg.locator(f'#kgGuide .kgGuideRow[data-kg="{key}"]').click(); pg.wait_for_timeout(300)
        ok(f"the {key} line closes the guide and opens {key}", pg.evaluate("document.getElementById('kgGuide').classList.contains('hidden')") and pg.evaluate(js))
    pg.goto(URL); pg.wait_for_timeout(600); pg.click("#kgHelp"); pg.wait_for_timeout(120)
    pg.locator('#kgGuide .kgGuideRow[data-kg="fighting"]').click(); pg.wait_for_load_state(); pg.wait_for_timeout(500)
    ok("the SAVO Fighting Legends line opens the fighting game", pg.url.endswith("/fighting.html"))
    ok("no page errors", not errs, errs)
    pg.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
