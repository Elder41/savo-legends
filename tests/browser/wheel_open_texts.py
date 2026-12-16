"""Lucky Wheel open to everyone: page texts (proposal of 2026-12-16, test branch only).
No "final testing" / "opening soon" for the wheel any more; the rewards page, the Guide (English and Spanish)
and the wheel note say that SAVO prizes need 50 mining actions on 3 different days. The wheel itself is shown
or hidden by the game server, as before; nothing here changes prizes, odds, pools or payouts.
   python3 tests/browser/wheel_open_texts.py <repo folder>"""
import sys, os, json
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); URL = "file://" + REPO + "/index.html"
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
def route(r, q):
    if "workers.dev" in q.url: return r.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "open": False, "messages": [], "tournaments": []}))
    return r.continue_() if q.url.startswith("file://") else r.abort()
STATUS = {"ok": True, "open": True, "testMode": False,
          "slices": [{"key": "crystals_5", "label": "5 crystals", "kind": "game", "chance": 60, "fallback": None},
                     {"key": "savo_10", "label": "10 SAVO", "kind": "savo", "chance": 40, "fallback": "5 crystals"}],
          "pools": {"day": "2026-12-16", "savo": {"total": "1000", "used": "0", "left": "1000"}, "klv": None, "nft": None},
          "payouts": {"automatic": True, "paused": False}, "rules": {"cooldownHours": 24, "minMineActions": 50, "minMineDays": 3, "onePerDay": True},
          "me": {"canSpin": True, "nextSpinAt": 0, "synced": True, "mineActions": 12, "mineDays": 1, "onchainPrizesUnlocked": False, "history": []}}
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 390, "height": 844}); pg.route("**/*", route)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL); pg.wait_for_timeout(900)
    html = pg.content()
    for bad in ["final testing", "opening soon", "open to everyone soon", "opens for all players soon", "Opening for all players soon", "Se abre pronto"]:
        ok(f"no wheel text says {bad!r}", bad not in html)
    notice = pg.evaluate("[...document.querySelectorAll('.notice')].map(e => e.textContent).join(' ')")
    ok("rewards notice: SAVO paid automatically, needs 50 mining actions on 3 different days", "paid automatically" in notice and "50 active mining actions on 3 different days" in notice)
    ok("wheel title and City card say «1 free spin every 24 hours», never «every day»", "free spin every day" not in html and html.count("1 free spin every 24 hours") == 2)
    ok("reward log: one free spin every 24 hours", "one free spin every 24 hours" in pg.evaluate("document.getElementById('rewardLog').textContent"))
    for lang, want in (("en", "One free spin every 24 hours. SAVO prizes after 50 mining actions on 3 days."),
                       ("es", "Un giro gratis cada 24 horas. Premios en SAVO tras 50 acciones de minería en 3 días.")):
        pg.evaluate(f"localStorage.setItem('savoGuideLang', '{lang}')"); pg.reload(); pg.wait_for_timeout(700)
        pg.click("#kgHelp"); pg.wait_for_timeout(200)
        ok(f"Guide ({lang}): Lucky Wheel line", want in pg.evaluate("document.getElementById('kgGuide').innerText"))
        pg.keyboard.press("Escape")
    # The wheel note for a wallet that has not mined enough yet shows actions AND days.
    pg.evaluate("st => { window.savoServer.wheelStatus = async () => st; }", STATUS)
    pg.evaluate("window.savoLuckyWheel.refresh()"); pg.wait_for_timeout(200)
    pg.evaluate("window.savoLuckyWheel.open()"); pg.wait_for_timeout(300)
    note = pg.evaluate("document.getElementById('lwNote').textContent")
    ok("wheel note: SAVO prizes unlock after 50 mining actions on 3 different days (you: 12 actions, 1 day)", "50 mining actions on 3 different days (you: 12 actions, 1 day)" in note, note)
    ok("no page errors", not errs, errs[:2])
    b.close()
print(f"\n{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
