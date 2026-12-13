"""Swamp Defense world 3 (levels 101-150): Firefly Bayou, Bog Frogs and the Frog Queen.

   python3 tests/browser/swamp_world3.py <repo folder>
"""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
ok_n = 0; total = 0
def ok(label, cond, extra=""):
    global ok_n, total
    total += 1; ok_n += bool(cond); print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  {extra}"))

W2_SAVE = '{"v":1,"unlocked":100,"stars":{"1":3,"99":2},"fails":{"100":1},"coins":4321,"upg":{"dmg":21,"rate":22,"hp":23,"ammo":5,"shield":5}}'
with sync_playwright() as p:
    b = p.chromium.launch()
    for vw, vh, label in [(844, 390, "landscape"), (390, 844, "portrait")]:
        pg = b.new_page(viewport={"width": vw, "height": vh}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.route("**/*", lambda r: r.continue_() if r.request.url.startswith("file://") else r.abort())
        pg.goto((ROOT / "index.html").as_uri()); pg.wait_for_timeout(700)
        D = lambda js: pg.evaluate("() => SwampDefense.debug." + js)
        # a player at level 100 (end of world 2) keeps everything
        pg.evaluate(f"() => {{ localStorage.setItem('savoSwampDefense.v1', '{W2_SAVE}'); SwampDefense.open(); }}"); pg.wait_for_timeout(300)
        prog = D("progress()")
        ok(f"[{label}] a world-2 save loads unchanged", prog["unlocked"] == 100 and prog["coins"] == 4321 and prog["stars"] == {"1": 3, "99": 2} and prog["upg"]["dmg"] == 21, prog)
        ok(f"[{label}] the map has three world tabs", pg.locator('[data-sd="world"]').count() == 3)
        pg.click('[data-sd="world"][data-w="3"]'); pg.wait_for_timeout(150)
        ok(f"[{label}] World 3 tab shows levels 101-150, locked until level 100 is cleared",
           "Firefly Bayou" in pg.inner_text(".sdWorld") and pg.locator("#sdGrid .sdLvl.locked").count() == 50 and "Clear level 100" in pg.inner_text("#sdSheet"))
        # frogs only in world 3; turtles stay
        t99 = pg.evaluate("() => [1,2,3].flatMap(w => SwampDefense.debug.plan(w, 99).list)")
        t101 = pg.evaluate("() => [1,2,3].flatMap(w => SwampDefense.debug.plan(w, 101).list)")
        ok(f"[{label}] no Bog Frogs before world 3, frogs (and turtles) in world 3", "frog" not in t99 and t101.count("frog") >= 3 and "turtle" in t101, (t101.count("frog"),))
        # difficulty keeps rising smoothly from world 2 into world 3 (no jump)
        m = pg.evaluate("() => [99, 100, 101, 102, 150].map(L => SwampDefense.debug.plan(1, L).hpMul)")
        ok(f"[{label}] no jump at level 101: world 3 starts with a small breather, then grows gently", abs(m[2] - m[0]) < 0.3 and m[2] < m[3] < m[4] and m[4] - m[2] < 0.3, m)
        # clearing level 100 opens world 3
        D("level(100)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("lock(false)"); D("wave(3)"); D("clear()"); D("sim(0.2)")
        st = D("state()"); txt = pg.inner_text("#sdSheet")
        ok(f"[{label}] clearing level 100 says World 2 complete and opens World 3", st["state"] == "won" and "World 2 complete!" in txt and "Firefly Bayou" in txt and D("progress()")["unlocked"] == 101, txt[:140])
        # a Bog Frog rests, then leaps; it reaches the cabin at about a croc's average speed and bites
        D("level(110)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("spawn('frog')"); D("sim(0.5)")
        xs, hy = [], []
        for _ in range(28):
            D("sim(0.1)"); t = D("targets()")[0]; xs.append(t["x"]); hy.append(t["y"])
        moves = [xs[i] - xs[i + 1] for i in range(len(xs) - 1)]
        ok(f"[{label}] the frog moves in leaps (rests, then jumps)", any(m_ < 0.5 for m_ in moves) and any(m_ > 8 for m_ in moves), [round(m_, 1) for m_ in moves])
        ok(f"[{label}] a leaping frog is higher in the air (its hit box follows it)", max(hy) - min(hy) > 25, (min(hy), max(hy)))
        for _ in range(200):
            if D("ents()")[0]["state"] == "bite": break
            D("sim(0.5)")
        ok(f"[{label}] the frog reaches the cabin and bites", D("ents()")[0]["state"] == "bite")
        pg.screenshot(path=f"/tmp/w3_frog_{label}.png")
        # a bullet does full damage to a frog (no shell)
        e = D("ents()")[0]; D("hit(0, 10, true)"); e2 = D("ents()")[0]
        ok(f"[{label}] bullets do full damage to a frog", abs((e["hp"] - e2["hp"]) - 10) < 0.01, (e, e2))
        # bosses: Swamp King on 110-140, Frog Queen on 150 (summons frogs)
        D("level(140)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("spawn('boss')"); D("sim(0.2)")
        ok(f"[{label}] level 140 boss is the Swamp King", pg.inner_text("#sdBossName") == "Swamp King")
        D("level(150)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("spawn('boss')"); D("sim(8)")
        types = [x["type"] for x in D("ents()")]
        ok(f"[{label}] level 150 boss is the Frog Queen and she calls Bog Frogs", pg.inner_text("#sdBossName") == "Frog Queen" and "frog" in types, types)
        pg.screenshot(path=f"/tmp/w3_boss_{label}.png")
        # level 150 is the last level: clearing it says more worlds are coming
        D("lock(false)"); D("clear()"); D("wave(3)"); D("clear()"); D("sim(0.2)")
        txt = pg.inner_text("#sdSheet")
        ok(f"[{label}] clearing level 150 completes World 3 and says more worlds are coming", "World 3 complete!" in txt and "More worlds are coming" in txt, txt[:160])
        ok(f"[{label}] no page errors", not errs, errs[:3])
        pg.close()
    b.close()
print(f"{ok_n}/{total} passed")
