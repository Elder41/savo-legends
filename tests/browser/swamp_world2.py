"""Swamp Defense world 2 (levels 51-100): Mangrove, Shell Turtles and the Giant Turtle.

   python3 tests/browser/swamp_world2.py <repo folder>
"""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
ok_n = 0; total = 0
def ok(label, cond, extra=""):
    global ok_n, total
    total += 1; ok_n += bool(cond); print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  {extra}"))

W1_SAVE = '{"v":1,"unlocked":50,"stars":{"1":3,"49":2},"fails":{"50":1},"coins":1234,"upg":{"dmg":11,"rate":12,"hp":13,"ammo":5,"shield":5}}'
with sync_playwright() as p:
    b = p.chromium.launch()
    for vw, vh, label in [(844, 390, "landscape"), (390, 844, "portrait")]:
        pg = b.new_page(viewport={"width": vw, "height": vh}); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto((ROOT / "index.html").as_uri()); pg.wait_for_timeout(700)
        D = lambda js: pg.evaluate("() => SwampDefense.debug." + js)
        # a player who is at level 50 of world 1 keeps everything
        pg.evaluate(f"() => {{ localStorage.setItem('savoSwampDefense.v1', '{W1_SAVE}'); SwampDefense.open(); }}"); pg.wait_for_timeout(300)
        prog = D("progress()")
        ok(f"[{label}] a world-1 save loads unchanged", prog["unlocked"] == 50 and prog["coins"] == 1234 and prog["stars"] == {"1": 3, "49": 2} and prog["upg"]["dmg"] == 11, prog)
        ok(f"[{label}] the map opens on World 1 with 50 levels", "World 1" in pg.inner_text(".sdWorld") and pg.locator("#sdGrid .sdLvl").count() == 50)
        pg.click('[data-sd="world"][data-w="2"]'); pg.wait_for_timeout(150)
        ok(f"[{label}] World 2 tab shows levels 51-100, locked until level 50 is cleared",
           "Mangrove" in pg.inner_text(".sdWorld") and pg.locator("#sdGrid .sdLvl.locked").count() == 50 and "Clear level 50" in pg.inner_text("#sdSheet"))
        # world-1 levels have no turtles, world-2 levels do
        t50 = pg.evaluate("() => [1,2,3].flatMap(w => SwampDefense.debug.plan(w, 49).list)")
        t51 = pg.evaluate("() => [1,2,3].flatMap(w => SwampDefense.debug.plan(w, 51).list)")
        ok(f"[{label}] no Shell Turtles in world 1, turtles in world 2", "turtle" not in t50 and t51.count("turtle") >= 3, (t51.count("turtle"),))
        # clearing level 50 opens world 2
        D("level(50)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("lock(false)"); D("wave(3)"); D("clear()"); D("sim(0.2)")
        st = D("state()"); txt = pg.inner_text("#sdSheet")
        ok(f"[{label}] clearing level 50 says World 1 complete and opens World 2", st["state"] == "won" and "World 1 complete!" in txt and "World 2" in txt and D("progress()")["unlocked"] == 51, txt[:120])
        # shells: bullets glance off while the turtle swims, full damage while it bites, blasts always hurt
        D("level(55)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("spawn('turtle')"); D("sim(0.5)")
        e = D("ents()")[0]; D("hit(0, 100, true)"); e2 = D("ents()")[0]
        ok(f"[{label}] a bullet on a swimming Shell Turtle does 35% damage", abs((e["hp"] - e2["hp"]) - 35) < 0.01, (e, e2))
        pg.evaluate("() => { const g = SwampDefense.debug; }")
        hp0 = e2["hp"]; D("blast(0, 20)"); e3 = D("ents()")[0]
        ok(f"[{label}] a grenade or rocket blast does full damage to a turtle", abs((hp0 - e3["hp"]) - 20) < 0.5, (hp0, e3))
        for _ in range(80):
            if D("ents()")[0]["state"] == "bite": break
            D("sim(0.5)")
        b0 = D("ents()")[0]; D("hit(0, 10, true)"); b1 = D("ents()")[0]
        ok(f"[{label}] a biting turtle (head out) takes full bullet damage", b0["state"] == "bite" and abs((b0["hp"] - b1["hp"]) - 10) < 0.01, (b0, b1))
        pg.screenshot(path="/tmp/w2_turtle_bite.png")
        # bosses: Swamp King on 60-90, Giant Turtle on 100
        D("level(90)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("spawn('boss')"); D("sim(0.2)")
        ok(f"[{label}] level 90 boss is the Swamp King", pg.inner_text("#sdBossName") == "Swamp King" and not D("ents()")[0]["turtle"])
        D("level(100)"); D("speed(0)"); D("lock(true)"); D("clear()"); D("spawn('boss')"); D("sim(0.5)")
        bt = D("ents()")[0]; D("hit(0, 100, true)"); bt2 = D("ents()")[0]
        ok(f"[{label}] level 100 boss is the Giant Turtle with a shell (bullets 50%)", pg.inner_text("#sdBossName") == "Giant Turtle" and bt["turtle"] and abs((bt["hp"] - bt2["hp"]) - 50) < 0.01, (bt, bt2))
        pg.screenshot(path=f"/tmp/w2_boss_{label}.png")
        ok(f"[{label}] playing a level from the debug tools does not unlock more levels", D("progress()")["unlocked"] == 100)
        ok(f"[{label}] no page errors", not errs, errs[:3])
        pg.close()
    b.close()
print(f"{ok_n}/{total} passed")
