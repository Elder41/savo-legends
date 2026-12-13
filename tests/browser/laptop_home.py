# Home on laptop screens (owner report, 2026-12-13): with the browser bars a laptop window is often
# 620-780px tall. The bottom row and the chat button must not cover the cards or the menu.
#   python3 tests/browser/laptop_home.py .
import sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
JS = """(()=>{const R=s=>[...document.querySelectorAll(s)].map(e=>e.getBoundingClientRect());
 const hit=(a,b)=>a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1;
 const cards=R('#kg .kgCard'),bar=R('#kg .kgBottom')[0],chat=R('#kg .kgChat')[0],nav=R('#kg .kgLeft')[0];
 return {cardsBar:cards.some(c=>hit(c,bar)),navChat:hit(nav,chat),cardsNav:cards.some(c=>hit(c,nav)),
   inView:cards.every(c=>c.bottom<=innerHeight&&c.right<=innerWidth)}})()"""
with sync_playwright() as p:
    b = p.chromium.launch()
    for w, h in [(1230, 640), (1280, 650), (1366, 657), (1280, 720), (1440, 760), (1536, 730), (1920, 950)]:
        pg = b.new_page(viewport={"width": w, "height": h})
        pg.route("**/*", lambda r, q: r.continue_() if q.url.startswith("file://") else r.abort())
        pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(500)
        r = pg.evaluate(JS)
        ok(f"{w}x{h}: bottom row clear of the cards", not r["cardsBar"])
        ok(f"{w}x{h}: chat button clear of the menu", not r["navChat"])
        ok(f"{w}x{h}: cards clear of the menu and on screen", not r["cardsNav"] and r["inView"])
        pg.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
