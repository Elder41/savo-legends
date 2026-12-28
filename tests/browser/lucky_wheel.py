"""SAVO Lucky Wheel page test, with a mocked game server.
   python3 tests/browser/lucky_wheel.py <repo folder> [screenshot folder]"""
import json, sys, os, copy, time
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
HASH = "ab" * 32
def P(**m):
    base = {"stone": 0, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1, "pickaxeCount": 0}; base.update(m)
    return {"level": 1, "xp": 0, "wins": 0, "crystals": base["crystal"], "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": base, "miningStats": {"actions": 120, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
BASE = [("crystals_5", "5 crystals", "game", 21.28, None), ("savo_10", "10 SAVO", "savo", 19.15, "5 crystals"), ("chest_common", "Common chest", "game", 14.89, None),
        ("stone_25", "25 stone", "game", 17.02, None), ("savo_25", "25 SAVO", "savo", 10.64, "10 crystals"), ("pickaxes_3", "3 pickaxes", "game", 8.51, None),
        ("chest_rare", "Rare chest", "game", 6.38, None), ("savo_100", "100 SAVO", "savo", 2.13, "25 crystals")]
def slices(extra=False):
    out = [{"key": k, "label": l, "kind": kind, "chance": c, "fallback": f} for k, l, kind, c, f in BASE]
    if extra:
        out.insert(5, {"key": "klv", "label": "100 KLV", "kind": "klv", "chance": 4, "fallback": "10 crystals"})
        out.insert(8, {"key": "nft", "label": "NFT", "kind": "nft", "chance": 2, "fallback": "25 crystals"})
    return out
now = lambda: int(time.time())
srv = {"open": False, "v": 3, "p": P(), "history": [], "canSpin": True, "next": 0, "extra": False, "spin": None, "calls": [], "spinError": None}
def status(auth):
    if not srv["open"]: return {"ok": True, "open": False}
    out = {"ok": True, "open": True, "testMode": False, "slices": slices(srv["extra"]),
           "pools": {"day": "2026-12-07", "savo": {"total": "1000", "used": "360", "left": "640"},
                     "klv": {"total": "2000", "used": "300", "left": "1700"} if srv["extra"] else None,
                     "nft": {"dailyLimit": 1, "wonToday": 0, "available": [{"name": "<img src=x onerror=window.__xss=1>", "category": "hero"}]} if srv["extra"] else None},
           "payouts": {"automatic": True, "paused": False}, "rules": {"cooldownHours": 24, "minMineActions": 50, "onePerDay": True}}
    if auth:
        out["me"] = {"canSpin": srv["canSpin"], "nextSpinAt": srv["next"], "synced": True, "mineActions": 120, "onchainPrizesUnlocked": True, "history": srv["history"]}
    return out
def J(route, status_, obj): return route.fulfill(status=status_, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/wheel/status" in u:
        srv["calls"].append(("status", req.headers.get("authorization")))
        return J(route, 200, status(req.headers.get("authorization")))
    if "workers.dev/api/player/wheel/spin" in u:
        srv["calls"].append(("spin", req.headers.get("authorization"), req.post_data))
        if srv["spinError"]: return J(route, 409, {"ok": False, "alreadySpun": True, "error": srv["spinError"]})
        res = srv["spin"]
        if res["kind"] == "game":
            srv["v"] += 1; srv["p"]["miners"]["crystal"] += 5; srv["p"]["crystals"] = srv["p"]["miners"]["crystal"]
        srv["canSpin"] = False; srv["next"] = now() + 86400
        pay = None if res["kind"] == "game" else {"status": "pending", "asset": "SAVO-3EX7", "amount": "25", "txHash": None, "explorer": None}
        srv["history"].insert(0, {"id": "s" + str(len(srv["history"])), "at": now(), "prize": res["slice"], "kind": res["kind"], "label": res["label"], "note": res.get("note"), "payout": pay})
        return J(route, 200, {"ok": True, "result": {"spinId": "x" * 24, "payout": None if res["kind"] == "game" else {"status": "pending", "automatic": True}, **res},
                              "nextSpinAt": srv["next"], "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/shop/products" in u: return J(route, 200, {"ok": True, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000, "formula": "x"}})
    if "workers.dev/api/market" in u: return J(route, 200, {"ok": True, "offers": [], "enabled": True, "feePercent": 3, "minPriceKlv": "10"})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": []})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=3 if SHOTS else 1)
    pg = ctx.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(1200)
    vis = lambda i: pg.evaluate(f"!document.getElementById('{i}').classList.contains('hidden')")
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    shot = lambda name: SHOTS and pg.screenshot(path=os.path.join(SHOTS, name))
    ok("server says closed: no wheel entry in the City", not vis("lwEntry"))

    srv["open"] = True
    pg.click('[data-tab="city"]'); pg.wait_for_timeout(500)
    ok("open: entry card in the City", vis("lwEntry") and "SAVO Lucky Wheel" in T("lwEntry"))
    pg.click("#lwOpen"); pg.wait_for_timeout(500)
    ok("signed out: wheel visible, spin disabled", vis("lwScreen") and pg.evaluate("document.getElementById('lwSpinBtn').disabled") and "Sign in to spin" in T("lwSpinBtn"))
    ok("8 slices drawn from the server", pg.evaluate("document.querySelectorAll('#lwRot path.lwSlice').length") == 8)
    ok("SAVO pool shown", "640" in T("lwPools") and "1000 SAVO left" in T("lwPools"))
    pg.click("#lwInfo"); pg.wait_for_timeout(200)
    odds = T("lwOddsList")
    ok("odds sheet lists every slice with its chance", all(l in odds for _, l, *_ in BASE) and "2.13%" in odds and "25 crystals if its pool is used up" in odds)
    ok("rules: free, server decides, daily pool", "no purchase needed" in T("lwOddsFine") and "server decides" in T("lwOddsFine") and "1000 SAVO" in T("lwOddsFine"))
    shot("lucky_wheel_2_odds.png")
    pg.click("#lwOddsClose")
    pg.click("#lwBack"); pg.wait_for_timeout(200)
    ok("back closes the wheel", not vis("lwScreen"))

    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
    ok("after sign-in the status is read with the session", ("status", "Bearer TOKEN-A") in srv["calls"])
    pg.click("#lwOpen"); pg.wait_for_timeout(500)
    ok("signed in: SPIN · free", not pg.evaluate("document.getElementById('lwSpinBtn').disabled") and "SPIN" in T("lwSpinBtn"))
    shot("lucky_wheel_1_ready.png")
    srv["spin"] = {"slice": "savo_25", "kind": "savo", "label": "25 SAVO", "note": None}
    pg.click("#lwSpinBtn"); pg.wait_for_timeout(300)
    spins = [c for c in srv["calls"] if c[0] == "spin"]
    ok("spin request: session only, empty body", len(spins) == 1 and spins[0][1] == "Bearer TOKEN-A" and json.loads(spins[0][2]) == {})
    ok("button locked while spinning", pg.evaluate("document.getElementById('lwSpinBtn').disabled") and "Spinning" in T("lwSpinBtn"))
    pg.wait_for_timeout(4700)
    rot = pg.evaluate("getComputedStyle(document.getElementById('lwRot')).transform")
    ok("wheel stopped on the server's slice (25 SAVO at the pointer)", pg.evaluate("""(() => { const m = /rotate\\((-?[0-9.]+)deg\\)/.exec(document.getElementById('lwRot').style.transform); const a = ((Number(m[1]) % 360) + 360) % 360; return Math.abs(a - (360 - 4 * 45)) < 0.01; })()"""))
    ok("win modal: 25 SAVO, sent automatically", vis("lwWin") and T("lwWinText") == "25 SAVO" and "sent automatically to your Klever Wallet" in T("lwWinPay"))
    shot("lucky_wheel_3_win.png")
    pg.click("#lwWinOk"); pg.wait_for_timeout(300)
    ok("after the spin: come back tomorrow + countdown", "Come back tomorrow" in T("lwSpinBtn") and "Next free spin in 2" in T("lwNote"))
    ok("history: pending payout", "25 SAVO" in T("lwHistory") and "Sending" in T("lwHistory"))
    srv["history"][0]["payout"] = {"status": "paid", "asset": "SAVO-3EX7", "amount": "25", "txHash": HASH, "explorer": "https://kleverscan.org/transaction/" + HASH}
    pg.evaluate("savoLuckyWheel.refresh()"); pg.wait_for_timeout(400)
    ok("history: paid with a link to the transaction", pg.evaluate("document.querySelector('#lwHistory a.lwChip.paid').href") == "https://kleverscan.org/transaction/" + HASH)
    shot("lucky_wheel_4_history.png")

    srv["spinError"] = "You already used today's free spin."
    srv["canSpin"] = True
    pg.evaluate("savoLuckyWheel.refresh()"); pg.wait_for_timeout(300)
    pg.click("#lwSpinBtn"); pg.wait_for_timeout(500)
    ok("server refusal shown, nothing won", "already used" in T("lwNote") and not vis("lwWin"))
    srv["spinError"] = None

    # Game prize applied to the progress; KLV and NFT slices; reduced motion.
    pg.emulate_media(reduced_motion="reduce")
    srv["extra"] = True; srv["canSpin"] = True
    pg.evaluate("savoLuckyWheel.refresh()"); pg.wait_for_timeout(400)
    ok("10 slices with KLV and NFT", pg.evaluate("document.querySelectorAll('#lwRot path.lwSlice').length") == 10 and "KLV" in pg.evaluate("document.getElementById('lwRot').textContent"))
    ok("KLV and NFT pools shown", "1700" in T("lwPools").replace(",", "") and "NFT prizes available" in T("lwPools"))
    ok("server text is never run as HTML", not pg.evaluate("window.__xss === 1") and pg.evaluate("document.querySelectorAll('#lwScreen img').length") == 0)
    shot("lucky_wheel_5_klv_nft.png")
    srv["spin"] = {"slice": "crystals_5", "kind": "game", "label": "5 crystals", "note": None}
    before = pg.evaluate("state.miners.crystal")
    pg.click("#lwSpinBtn"); pg.wait_for_timeout(800)
    ok("game prize: added to inventory, progress updated from the server", T("lwWinText") == "5 crystals" and "inventory" in T("lwWinPay") and pg.evaluate("state.miners.crystal") == before + 5)
    pg.click("#lwWinOk")
    ok("no horizontal overflow on a 390 px phone", pg.evaluate("document.getElementById('lwScreen').scrollWidth <= 390"))
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
