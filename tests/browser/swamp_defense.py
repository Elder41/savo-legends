"""Swamp Defense practice prototype: opens from Battles, plays (aim, fire, weapons, grenade, rocket,
shield, waves, Swamp King, defeat, victory, pause, exit) and NEVER calls the server or changes the
stored game data.
   python3 tests/browser/swamp_defense.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
api_calls = []
def handle(route, req):
    u = req.url
    if "workers.dev" in u:
        api_calls.append(u)
        return route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True, "messages": [], "tournaments": [], "offers": []}))
    return route.continue_() if u.startswith("file://") else route.abort()

with sync_playwright() as p:
    b = p.chromium.launch()
    for vw, vh, label in ((390, 844, "phone portrait"), (844, 390, "phone landscape"), (844, 326, "landscape with browser bar"), (430, 932, "big phone portrait"), (375, 667, "small phone portrait")):
        ctx = b.new_context(viewport={"width": vw, "height": vh}, device_scale_factor=3 if SHOTS else 1, has_touch=True)
        pg = ctx.new_page(); pg.route("**/*", handle)
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(700)
        STORE = "JSON.stringify(Object.entries(localStorage).filter(([k]) => k !== 'savoSwampDefense.v1').sort())"
        store_before = pg.evaluate(STORE)
        D = lambda js: pg.evaluate("SwampDefense.debug." + js)
        S = lambda: pg.evaluate("SwampDefense.debug.state()")

        pg.click('#kg [data-kg="battles"]'); pg.wait_for_timeout(200)
        pg.click('#kgPick [data-pick="hero"]'); pg.wait_for_timeout(300)
        ok(f"[{label}] Hero Battle still opens the battle arena", pg.locator("#battle").is_visible() and not pg.locator("#kg").is_visible())
        pg.go_back(); pg.wait_for_timeout(300)
        pg.click('#kg [data-kg="battles"]'); pg.wait_for_timeout(200)
        ok(f"[{label}] Battles shows Hero Battle and Swamp Defense", pg.locator('#kgPick [data-pick="hero"]').is_visible() and pg.locator('#kgPick [data-pick="swamp"]').is_visible())
        pg.click('#kgPick [data-pick="swamp"]'); pg.wait_for_timeout(600)
        ok(f"[{label}] Swamp Defense opens with its intro", pg.locator("#sdRoot").is_visible() and "Swamp Defense" in pg.inner_text("#sdSheet"))
        ok(f"[{label}] intro says it is practice (no SAVO, KLV or items)", "no SAVO, KLV or items" in pg.inner_text("#sdSheet"))
        box = pg.locator("#sdStage").bounding_box()
        ok(f"[{label}] the whole game fits the screen", box["x"] >= -1 and box["y"] >= -1 and box["x"] + box["width"] <= vw + 1 and box["y"] + box["height"] <= vh + 1, box)
        ok(f"[{label}] the swamp fills the whole screen (no bars)", abs(box["width"] - vw) <= 2 and abs(box["height"] - vh) <= 2, box)
        small = pg.evaluate("[...document.querySelectorAll('#sdRoot .sdItem, #sdRoot .sdFire, #sdRoot .sdPause')].map(e => e.getBoundingClientRect()).filter(r => r.width < 30 || r.height < 30).length")
        ok(f"[{label}] buttons stay big enough to touch", small == 0, small)
        SHOTS and pg.screenshot(path=os.path.join(SHOTS, f"swamp_intro_{vw}x{vh}.png"))

        pg.click('[data-sd="start"]'); pg.wait_for_timeout(100); D("speed(0)")
        st = S()
        ok(f"[{label}] start: wave 1, cabin 100, rifle", st["state"] == "play" and st["wave"] == 1 and st["cabin"] == 100 and st["weapon"] == "rifle", st)
        if label == "phone portrait":
            pg.evaluate("SwampDefense.debug.scene({wave:3,score:1240,enemies:[['croc',345,392],['croc',440,338],['bigcroc',470,410]],aimX:340,aimY:330})")
            SHOTS and pg.screenshot(path=os.path.join(SHOTS, "swamp_scene_390x844.png"))
            D("wave(1)")
        if label == "phone landscape":
            pg.evaluate("SwampDefense.debug.scene({wave:3,score:1240,enemies:[['croc',345,392],['croc',520,338],['bigcroc',700,410],['flyer',820,190]],aimX:340,aimY:330})")
            SHOTS and pg.screenshot(path=os.path.join(SHOTS, "swamp_scene_844x390.png"))
            D("wave(1)")
        # --- aim and fire at a crocodile
        D("clear()"); D("lock(true)")
        pg.evaluate("(() => { const d = SwampDefense.debug; d.spawn('croc'); })()")
        pg.evaluate("(() => { const d = SwampDefense.debug; d.aim(330, 340); d.hold(true); })()")
        # walk the crocodile into the line of fire, then shoot
        for _ in range(40):
            pg.evaluate("(() => { const d = SwampDefense.debug, t = d.targets()[0]; if (t && t.x < 600) d.aim(t.x, t.y); })()")
            D("step(0.25)")
            if S()["kills"] >= 1: break
        D("hold(false)"); D("step(1.2)")
        st = S()
        ok(f"[{label}] holding fire kills a crocodile", st["kills"] >= 1, st)
        ok(f"[{label}] coins (score) arrive after the kill", st["score"] > 0, st["score"])
        # --- shotgun uses shells
        shells = S()["shells"]; pg.click("#sdGun"); ok(f"[{label}] first button switches to the shotgun", S()["weapon"] == "shotgun")
        D("hold(true)"); D("step(0.7)"); D("hold(false)")
        ok(f"[{label}] the shotgun spends shells", S()["shells"] < shells, (shells, S()["shells"]))
        pg.click("#sdGun"); ok(f"[{label}] and back to the rifle", S()["weapon"] == "rifle")
        # --- grenade and rocket
        pg.evaluate("(() => { const d = SwampDefense.debug; d.clear(); d.spawn('croc'); d.spawn('croc'); })()")
        pg.click("#sdGrenade"); ok(f"[{label}] grenade button arms a grenade", S()["armed"] == "grenade")
        k0 = S()["kills"]
        D("step(1)"); pg.evaluate("(() => { const d = SwampDefense.debug; d.aim(520, 370); d.hold(true); d.step(0.05); d.hold(false); })()")
        ok(f"[{label}] throwing spends one grenade", S()["grenades"] == 4 and S()["armed"] is None, S())
        D("step(1.0)")
        pg.click("#sdRocket"); D("step(1)"); D("hold(true)"); D("step(0.05)"); D("hold(false)"); D("step(1.0)")
        ok(f"[{label}] firing spends one rocket", S()["rockets"] == 2, S()["rockets"])
        # --- shield
        pg.evaluate("(() => { const d = SwampDefense.debug; d.clear(); d.spawn('bigcroc'); })()")
        for _ in range(60):
            D("step(0.5)")
            if S()["cabin"] < 100: break
        hp = S()["cabin"]; ok(f"[{label}] a crocodile at the porch hurts the cabin", hp < 100, hp)
        pg.click("#sdShield"); D("step(2)")
        ok(f"[{label}] the shield blocks all damage", S()["cabin"] == hp and S()["shield"]["n"] == 1, S()["cabin"])
        # --- waves
        D("lock(false)"); D("clear()"); D("step(0.5)")
        st = S(); ok(f"[{label}] clearing a wave starts the break", st["state"] == "between", st["state"])
        D("step(2.7)"); ok(f"[{label}] then the next wave starts", S()["wave"] == 2 and S()["state"] == "play", S())
        # --- pause stops the game
        pg.click("#sdPause"); w0 = S(); D("step(2)")
        ok(f"[{label}] pause stops the game", S()["state"] == "paused" and S()["queued"] == w0["queued"])
        pg.click('[data-sd="resume"]'); ok(f"[{label}] resume", S()["state"] == "play")
        # --- the Swamp King on wave 5
        pg.evaluate("SwampDefense.debug.wave(5)"); D("clear()"); D("spawn('boss')")
        ok(f"[{label}] the Swamp King appears with its life bar", "boss" in S()["enemies"] and pg.locator("#sdBoss").is_visible())
        D("clear()"); D("step(0.5)")
        st = S()
        ok(f"[{label}] defeating the last wave wins the game", st["state"] == "won" and st["bosses"] >= 1, st)
        ok(f"[{label}] level-clear card shows 3 waves, stars and the practice note", pg.inner_text("#sdResWaves") == "3" and "cleared!" in pg.inner_text("#sdSheet") and pg.locator("#sdResStars").count() == 1 and "No SAVO, KLV" in pg.inner_text("#sdSheet"))
        prog = D("progress()")
        ok(f"[{label}] a cleared level is saved: stars and the next level open", prog["unlocked"] == 2 and prog["stars"].get("1", 0) >= 1 and prog["coins"] > 0, prog)
        # --- upgrades spend practice coins only
        pg.click('[data-sd="upgrades"]'); pg.wait_for_timeout(100)
        D("setProgress({unlocked: 2, coins: 1000, stars: {1: 3}, upg: {}})"); D("map()"); pg.click('[data-sd="upgrades"]'); pg.wait_for_timeout(100)
        pg.click('[data-sd="buy"][data-u="dmg"]'); pg.wait_for_timeout(100)
        prog = D("progress()")
        ok(f"[{label}] buying an upgrade spends practice coins", prog["upg"]["dmg"] == 1 and prog["coins"] == 850, prog)
        ok(f"[{label}] upgrades screen says practice coins are not SAVO or KLV", "not SAVO or KLV" in pg.inner_text("#sdSheet"))
        # --- level map: locked levels cannot be played
        pg.click('[data-sd="map"]'); pg.wait_for_timeout(100)
        ok(f"[{label}] level map shows 50 levels, 2 open", pg.locator("#sdGrid .sdLvl").count() == 50 and pg.locator("#sdGrid .sdLvl:not(.locked)").count() == 2)
        ok(f"[{label}] locked level buttons are disabled", pg.locator('#sdGrid [data-l="3"]').is_disabled())
        pg.click('#sdGrid [data-l="2"]'); pg.wait_for_timeout(100); D("speed(0)")
        ok(f"[{label}] an open level starts from the map", S()["state"] == "play" and pg.inner_text("#sdWave").startswith("Lv 2"))
        SHOTS and label == "phone landscape" and pg.screenshot(path=os.path.join(SHOTS, "swamp_win_844x390.png"))
        # --- defeat
        D("hurt(10000)"); D("step(0.1)")
        ok(f"[{label}] the cabin at 0 ends the game", S()["state"] == "lost" and "The cabin fell" in pg.inner_text("#sdSheet"))
        # --- exit
        pg.click('[data-sd="map"]'); pg.wait_for_timeout(100); pg.click('[data-sd="exit"]'); pg.wait_for_timeout(200)
        ok(f"[{label}] Exit returns to the kingdom", not pg.locator("#sdRoot").is_visible() and pg.locator("#kg").is_visible())
        # --- nothing touched
        ok(f"[{label}] Swamp Defense made no server calls", not [u for u in api_calls if "/api/player" in u], api_calls[-3:])
        ok(f"[{label}] the game's own stored data is unchanged (only Swamp Defense practice progress is added)", pg.evaluate(STORE) == store_before)
        pg.reload(); pg.wait_for_timeout(600)
        ok(f"[{label}] practice progress survives a reload", pg.evaluate("JSON.parse(localStorage.getItem('savoSwampDefense.v1')).upg.dmg") == 1)
        pg.evaluate("localStorage.setItem('savoSwampDefense.v1', '{\"unlocked\": 999, \"coins\": -5, \"upg\": {\"dmg\": 9999}}'); SwampDefense.open()"); pg.wait_for_timeout(200)
        prog = D("progress()")
        ok(f"[{label}] edited or broken saved data is clamped to valid values", prog["unlocked"] == 100 and prog["coins"] == 0 and prog["upg"]["dmg"] == 100, prog)
        pg.evaluate("SwampDefense.close(); localStorage.removeItem('savoSwampDefense.v1')")
        ok(f"[{label}] no page errors", not errs, errs)
        ctx.close(); api_calls.clear()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
