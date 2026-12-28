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
    # Locked spots show the crystals they really give, with a lock, and the wheel says what is missing.
    T = lambda s: pg.inner_text(s)
    ok("wheel: progress to unlock SAVO, KLV and NFT prizes", T("#lwLockMine") == "Mining 12/50" and T("#lwLockDays") == "Days 1/3" and "50 times in total, on at least 3 different days" in T("#lwLockText"))
    wheel = lambda: pg.evaluate("[document.getElementById('lwRot').textContent.replace(/\\s+/g, ' '), document.querySelectorAll('#lwRot .lwPad').length]")
    w = wheel(); ok("wheel: the locked 10 SAVO spot shows 5 crystals and a lock", "SAVO" not in w[0] and w[0].count("5Crystals") == 2 and w[1] == 1, w)
    ok("chances sheet: still 10 SAVO and its chance, locked", pg.evaluate("document.getElementById('lwOddsList').textContent") == "5 crystals60%10 SAVO🔒 5 crystals until you unlock it40%")
    pg.evaluate("window.savoServer.wheelSpin = async () => ({ data: { result: { slice: 'savo_10', kind: 'game', label: '5 crystals', note: 'server note', payout: null } } })")
    pg.click("#lwSpinBtn"); pg.wait_for_timeout(4700)
    ok("win: says it was a locked spot and what is missing", T("#lwWinText") == "5 crystals" and "locked spot. It gives 10 SAVO after you unlock it: 50 mining taps on at least 3 different days (you: 12 taps, 1 day)" in T("#lwWinNote"), T("#lwWinNote"))
    if len(sys.argv) > 2: pg.screenshot(path=sys.argv[2] + "/wheel_win.png")
    pg.click("#lwWinOk")
    texts = lambda: pg.evaluate("['lwEntryText', 'lwLockTitle', 'lwOddsFine', 'lwHistory'].map(i => document.getElementById(i).textContent).join(' | ')")
    pg.evaluate("s => { s.me.history = [{ label: '5 crystals', at: 1, kind: 'game', note: 'SAVO, KLV and NFT prizes unlock after 50 mining actions', payout: null }]; window.__s = s; window.savoServer.wheelStatus = async () => window.__s; return window.savoLuckyWheel.refresh(); }", STATUS); pg.wait_for_timeout(200)
    w = texts(); ok("no text promises KLV or NFT when the wheel has none", "KLV" not in w and "NFT" not in w and "Unlock SAVO prizes" in w and "Crystals, SAVO, chests and more" in w, w)
    pg.evaluate("s => { window.__s = { ...s, slices: [...s.slices, { key: 'klv', label: '20 KLV', kind: 'klv', chance: 4, fallback: '10 crystals' }, { key: 'nft', label: 'NFT', kind: 'nft', chance: 2, fallback: '25 crystals' }] }; return window.savoLuckyWheel.refresh(); }", STATUS); pg.wait_for_timeout(200)
    w = texts(); ok("KLV and NFT come back to the texts when they are on the wheel", "Unlock SAVO, KLV and NFT prizes" in w and "Crystals, SAVO, KLV, NFT, chests and more" in w, w)
    pg.evaluate("delete window.__s")
    for name, change, savo, pads in (("unlocked", "s.me.onchainPrizesUnlocked = true", True, 0), ("pool used up", "s.pools.savo.left = '4'", False, 0), ("signed out", "s.pools.savo.left = '1,000'; delete s.me", True, 0)):
        pg.evaluate("s => { window.__s = window.__s || s; }", STATUS)
        pg.evaluate("c => { new Function('s', c)(window.__s); window.savoServer.wheelStatus = async () => window.__s; return window.savoLuckyWheel.refresh(); }", change); pg.wait_for_timeout(200)
        w = wheel(); ok(f"wheel, {name}: right spots, no locks, no progress box", ("SAVO" in w[0]) == savo and w[1] == pads and not pg.is_visible("#lwLock"), w)
    ok("no page errors", not errs, errs[:2])
    b.close()
print(f"\n{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
