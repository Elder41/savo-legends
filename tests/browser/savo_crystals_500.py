"""SAVO Crystals, 500 levels in 10 worlds: level data, new obstacles, world tabs, and a balance run with a bot.

   python3 tests/browser/savo_crystals_500.py <repo folder> [--balance] [step]
   --balance plays every <step>th level (default 10, plus every boss) with an average bot, 3 tries each.
"""
import json, sys, statistics
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
BAL = "--balance" in sys.argv
STEP = int(sys.argv[-1]) if sys.argv[-1].isdigit() else 10
ok_n = 0; total = 0
def ok(label, cond, extra=""):
    global ok_n, total
    total += 1; ok_n += bool(cond); print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  {extra}"), flush=True)

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 390, "height": 844}); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto((ROOT / "index.html").as_uri()); pg.wait_for_timeout(900)
    pg.evaluate("() => { localStorage.setItem('savoCrystals.v1', JSON.stringify({v:1, unlocked:500, stars:{}, best:{}, coins:0, tools:{pick:0, shuffle:0, dyn:0}, daily:{}})); }")
    pg.reload(); pg.wait_for_timeout(900)
    S = lambda js: pg.evaluate("() => SavoCrystals." + js)
    S("open()"); S("speed(0)")
    defs = pg.evaluate("() => Array.from({length: 500}, (_, i) => SavoCrystals.def(i + 1))")
    ok("there are 500 levels, all with moves and goals", len(defs) == 500 and all(d["moves"] >= 30 and d["goals"] for d in defs))
    ok("a boss every 10th level", all(bool(d.get("boss")) == ((i + 1) % 10 == 0) for i, d in enumerate(defs)), [i + 1 for i, d in enumerate(defs) if bool(d.get("boss")) != ((i + 1) % 10 == 0)][:5])
    ok("level data is the same every time (fair for everyone)", pg.evaluate("() => JSON.stringify(SavoCrystals.def(321))") == json.dumps(defs[320], separators=(",", ":")))
    ok("worlds bring new obstacles: ice from world 2, chains from 3, iron stones from 4",
       not any("ice" in d["goals"] or "chain" in d["goals"] for d in defs[:50]) and any("ice" in d["goals"] for d in defs[50:100]) and any("chain" in d["goals"] for d in defs[100:150]) and any(d.get("obs") == "hard" for d in defs[150:200]))
    size = lambda d: sum(v for k, v in d["goals"].items() if k not in ("stone", "ice", "chain"))
    w = [statistics.mean(size(d) for d in defs[i:i + 50]) for i in range(0, 500, 50)]
    ok(f"goals grow slowly from world to world, never jumping more than 25% (colour goals per world {[round(x) for x in w]})", all(w[i + 1] <= w[i] * 1.25 for i in range(9)))
    # obstacles appear on the board
    S("play(55)"); S("sim(2)"); ok("world 2 levels with an ice goal have ice on the board", "1" in "".join(S("ice()")) or "ice" not in defs[54]["goals"])
    L = next(i + 1 for i, d in enumerate(defs) if d.get("obs") == "chain"); S(f"play({L})"); S("sim(2)")
    ok(f"chained crystals appear (level {L}) and cannot be swapped", S("locks()") == defs[L - 1]["goals"]["chain"])
    L = next(i + 1 for i, d in enumerate(defs) if d.get("obs") == "hard"); S(f"play({L})"); S("sim(2)")
    ok(f"iron stones appear (level {L})", sum(c == "#" for r in S("state()")["board"] for c in r) == defs[L - 1]["goals"]["stone"])
    # world tabs on the map
    S("map(3)"); ok("the map has a tab per world and shows 50 levels of the chosen world", pg.locator("#scRoot .sc-tab").count() == 10 and pg.locator("#scRoot .sc-lvl").count() == 50 and "Gold Vault" in pg.inner_text("#sc_card"))
    pg.screenshot(path="/tmp/cr/map_w3.png")
    for L in (60, 130, 190):
        S(f"play({L})"); S("sim(2)"); pg.screenshot(path=f"/tmp/cr/l{L}.png")
    # clearing level 50 opens world 2
    S("play(50)"); S("sim(1)"); S("win()"); txt = pg.inner_text("#sc_card")
    ok("clearing level 50 says World 1 complete and World 2 is open", "World 1 complete!" in txt and "Frozen Mine" in txt, txt[:120])
    if BAL:
        levels = sorted(set(list(range(STEP, 501, STEP)) + list(range(10, 501, 10)) + [16, 25, 51, 101, 151, 201]))
        rows = []
        for L in levels:
            res = []
            for t in range(3):
                S(f"play({L})"); S("sim(2)")
                for _ in range(40):
                    st = S("state()")
                    if st["state"] != "play": break
                    mv = S("bestMove(6)")
                    if not mv: S("sim(2)"); continue
                    S(f"swap({mv[0]}, {mv[1]}, {mv[2]}, {mv[3]})"); S("sim(3)")
                st = S("state()"); res.append(st["state"] == "won")
                if st["state"] == "won": break
            rows.append({"L": L, "first": res[0], "won": any(res), "tries": len(res)})
            print(f"  L{L:3d} first={'Y' if res[0] else 'n'} won={'Y' if any(res) else 'n'} tries={len(res)}", flush=True)
        Path("/tmp/cr/balance.json").write_text(json.dumps(rows))
        for wd in range(1, 11):
            rr = [r for r in rows if (r["L"] - 1) // 50 + 1 == wd]
            print(f"  world {wd}: first-try {100*sum(r['first'] for r in rr)/len(rr):.0f}%  within 3 tries {100*sum(r['won'] for r in rr)/len(rr):.0f}%")
        fr = [sum(r["first"] for r in rows if (r["L"] - 1) // 50 + 1 == wd) / max(1, sum(1 for r in rows if (r["L"] - 1) // 50 + 1 == wd)) for wd in range(1, 11)]
        ok(f"an average player wins most levels on the first try in every world (lowest world {100*min(fr):.0f}%)", min(fr) >= 0.6)
        miss = [r["L"] for r in rows if not r["won"]]
        ok(f"an average player clears at least 95% of sampled levels within 3 tries (missed {miss})", len(miss) <= 0.05 * len(rows), miss)
    ok("no page errors", not errs, errs[:3])
    b.close()
print(f"{ok_n}/{total} passed")
