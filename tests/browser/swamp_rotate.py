"""Swamp Defense «Rotate screen» (owner approval 2026-12-15, test branch only).
Klever Wallet's browser keeps the page upright even when the phone is turned. «⟳ Rotate screen» (levels map and
pause menu, only while the screen is upright) draws the game sideways over the whole screen so the player turns
the phone and plays in landscape; «⟲ Rotate back» undoes it. Only the picture and the touch mapping change:
the game, its difficulty, levels and practice coins stay the same, and nothing is sent to the server.
   python3 tests/browser/swamp_rotate.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
URL = "file://" + REPO + "/index.html"
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
api = []
def handle(route, req):
    if "workers.dev" in req.url:
        # The kingdom page itself reads the chat and the tournaments list; only other calls count here.
        # Opening Swamp Defense reads the list of owned shop weapons (GET, as before this change); nothing else may be called.
        if not any(k in req.url for k in ("/api/messages", "/api/tournaments")) and not (req.method == "GET" and "/api/swamp/weapons" in req.url): api.append(req.method + " " + req.url)
        return route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "messages": [], "tournaments": [], "offers": []}))
    return route.continue_() if req.url.startswith("file://") else route.abort()
GEO = """() => { const r = e => { const b = document.getElementById(e).getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; };
  const btn = document.getElementById('sdRotBtn');
  return { root: r('sdRoot'), canvas: r('sdCanvas'), fire: r('sdFire'), pause: r('sdPause'), btn: btn ? btn.textContent : null,
           rotated: SwampDefense.debug.rotated(), vw: innerWidth, vh: innerHeight }; }"""
def inside(a, W, H, m=1): return a[0] >= -m and a[1] >= -m and a[0] + a[2] <= W + m and a[1] + a[3] <= H + m

with sync_playwright() as p:
    b = p.chromium.launch()
    # Reference: where a tap lands in the game when the screen really is landscape (Safari turned sideways).
    ref = {}
    for vw, vh, name in ((844, 390, "iPhone"), (915, 412, "Android"), (667, 375, "small iPhone")):
        ctx = b.new_context(viewport={"width": vw, "height": vh}, has_touch=True); pg = ctx.new_page(); pg.route("**/*", handle)
        pg.goto(URL); pg.wait_for_timeout(600); pg.evaluate("SwampDefense.open()"); pg.wait_for_timeout(200)
        d = pg.evaluate(GEO)
        ok(f"[{name} landscape] no Rotate button when the screen is already landscape", d["btn"] is None and not d["rotated"])
        pg.evaluate("SwampDefense.debug.level(1)"); pg.evaluate("SwampDefense.debug.lock(true)")
        ref[name] = []
        for fx, fy in ((0.3, 0.5), (0.7, 0.4), (0.5, 0.8), (0.9, 0.2)):
            pg.mouse.move(vw * fx, vh * fy); pg.wait_for_timeout(30); ref[name].append(pg.evaluate("SwampDefense.debug.input()"))
        ctx.close()

    for vw, vh, name in ((390, 844, "iPhone"), (412, 915, "Android"), (375, 667, "small iPhone")):
        api.clear()
        ctx = b.new_context(viewport={"width": vw, "height": vh}, device_scale_factor=2 if SHOTS else 1, has_touch=True)
        pg = ctx.new_page(); pg.route("**/*", handle); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(URL); pg.wait_for_timeout(600)
        STORE = "JSON.stringify(Object.entries(localStorage).filter(([k]) => !['savoSwampDefense.v1','savoSwampRotate'].includes(k)).sort())"
        before = pg.evaluate(STORE); prog0 = None
        pg.click('#kg [data-kg="battles"]'); pg.wait_for_timeout(200)
        pg.evaluate("SwampDefense.open()"); pg.wait_for_timeout(200)
        prog0 = pg.evaluate("SwampDefense.debug.progress()")
        pg.wait_for_timeout(800); api.clear()   # what the kingdom page loads by itself (shop, wheel) is not part of this check
        d = pg.evaluate(GEO)
        ok(f"[{name}] upright: «⟳ Rotate screen» on the levels map, game shown upright as before", d["btn"] == "⟳ Rotate screen" and not d["rotated"] and d["root"] == [0, 0, vw, vh], d["btn"])
        if SHOTS and name == "iPhone": pg.screenshot(path=os.path.join(SHOTS, "swamp_rotate_button.png"))
        pg.click("#sdRotBtn"); pg.wait_for_timeout(150)
        d = pg.evaluate(GEO)
        ok(f"[{name}] after the tap the game is drawn sideways over the whole screen", d["rotated"] and abs(d["root"][2] - vw) < 1 and abs(d["root"][3] - vh) < 1 and d["root"][:2] == [0, 0], d["root"])
        ok(f"[{name}] ... the game picture is landscape for the turned phone (taller than wide on the upright screen) and fully on screen",
           d["canvas"][3] > d["canvas"][2] and inside(d["canvas"], vw, vh) and inside(d["fire"], vw, vh) and inside(d["pause"], vw, vh), d["canvas"])
        ok(f"[{name}] ... the button now says «⟲ Rotate back» and the choice is kept on this phone", d["btn"] == "⟲ Rotate back" and pg.evaluate("localStorage.getItem('savoSwampRotate')") == "1")
        # Fire button: for the turned phone it is bottom-right, i.e. upright screen bottom-left.
        f = d["fire"]
        ok(f"[{name}] ... fire button sits at the bottom-right of the turned phone", f[0] < vw * 0.4 and f[1] + f[3] > vh * 0.75, f)
        pg.click('[data-sd="start"]'); pg.wait_for_timeout(150); pg.evaluate("SwampDefense.debug.lock(true)")
        if SHOTS and name == "iPhone": pg.screenshot(path=os.path.join(SHOTS, "swamp_rotated_play.png"))
        # A tap on the turned phone lands on the same game point as on a real landscape screen.
        W, H = vh, vw   # turned phone: width = upright height
        hits = []
        for (fx, fy), want in zip(((0.3, 0.5), (0.7, 0.4), (0.5, 0.8), (0.9, 0.2)), ref[name]):
            lx, ly = W * fx, H * fy                      # point on the turned phone
            pg.mouse.move(vw - ly, lx); pg.wait_for_timeout(30)   # the same point on the upright screen
            got = pg.evaluate("SwampDefense.debug.input()")
            hits.append(abs(got["x"] - want["x"]) < 1.5 and abs(got["y"] - want["y"]) < 1.5)
        ok(f"[{name}] aiming: every touch lands on the same game point as on a landscape screen", all(hits), hits)
        pg.mouse.move(vw * 0.6, vh * 0.3); s0 = pg.evaluate("SwampDefense.debug.state()")
        pg.mouse.down(); pg.wait_for_timeout(60); held = pg.evaluate("SwampDefense.debug.input()")["down"]; pg.mouse.up()
        ok(f"[{name}] firing works while turned", held and s0["state"] in ("play", "between"))
        pg.click("#sdPause"); pg.wait_for_timeout(100)
        d = pg.evaluate(GEO)
        ok(f"[{name}] pause menu also has «⟲ Rotate back»", d["btn"] == "⟲ Rotate back" and pg.evaluate("SwampDefense.debug.state().state") == "paused")
        pg.click("#sdRotBtn"); pg.wait_for_timeout(150)
        d = pg.evaluate(GEO)
        ok(f"[{name}] «Rotate back» returns to the upright game and keeps the game paused", not d["rotated"] and d["root"] == [0, 0, vw, vh] and d["btn"] == "⟳ Rotate screen"
           and pg.evaluate("SwampDefense.debug.state().state") == "paused" and pg.evaluate("localStorage.getItem('savoSwampRotate')") is None)
        pg.click("#sdRotBtn"); pg.wait_for_timeout(100)
        # Phone really turns (Safari): sideways drawing switches off by itself, back on when upright again.
        pg.set_viewport_size({"width": vh, "height": vw}); pg.wait_for_timeout(200)
        d = pg.evaluate(GEO)
        ok(f"[{name}] screen really landscape (Safari): game shown normally, not turned twice", not d["rotated"] and d["root"] == [0, 0, vh, vw], d["root"])
        pg.set_viewport_size({"width": vw, "height": vh}); pg.wait_for_timeout(200)
        ok(f"[{name}] upright again: back to the turned game (choice kept)", pg.evaluate(GEO)["rotated"])
        # Reopen: choice remembered.
        pg.evaluate("SwampDefense.close()"); pg.evaluate("SwampDefense.open()"); pg.wait_for_timeout(150)
        ok(f"[{name}] reopening Swamp Defense keeps the turned view", pg.evaluate(GEO)["rotated"])
        p1 = pg.evaluate("SwampDefense.debug.progress()")
        ok(f"[{name}] practice progress, coins and upgrades unchanged; other stored data unchanged; no server calls",
           p1 == prog0 and pg.evaluate(STORE) == before and not api, api[:2])
        ok(f"[{name}] no page errors", not errs, errs[:2])
        ctx.close()
    b.close()
print(f"\n{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
