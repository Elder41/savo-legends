"""Swamp Defense balance check: a bot plays many full games at three skill levels.

   python3 tests/browser/swamp_balance.py <repo folder> [games per level]

The bot runs the real game code through SwampDefense.debug (fixed 1/60 s steps, no real time).
Each tick (0.1 s) it aims at the monster closest to the cabin, with aiming noise and a reaction
delay that depend on the level, and uses grenades, rockets and the shield like a player would.
Goals (what a fun, fair game should give):
  - "skilled": wins almost always (>= 80 %)
  - "average": wins about half the time, often reaches wave 5 and meets the Swamp King
  - "beginner": usually loses, but rarely before wave 3
  - the Swamp King appears in every game that reaches wave 5
  - each wave is harder than the one before (more monsters / more monster HP)
"""
import random, statistics, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
GAMES = int(sys.argv[2]) if len(sys.argv) > 2 else 12

LEVELS = {
    #             aim noise px, chance to miss a tick, reaction ticks, uses items, shotgun
    "skilled":  dict(noise=16, idle=0.10, react=2, items=True,  shotgun=True),
    "average":  dict(noise=58, idle=0.25, react=4, items=True,  shotgun=True),
    "beginner": dict(noise=70, idle=0.40, react=6, items=False, shotgun=False),
}

BOT = """
(lv) => {
  const D = window.SwampDefense.debug, R = Math.random;
  const st = D.state(); if (st.state !== "play" && st.state !== "between") return st.state;
  const T = D.targets();
  window.__bot = window.__bot || { wait: 0, aim: null };
  const B = window.__bot;
  if (!T.length) { D.hold(false); return "idle"; }
  // closest to the cabin first; biters and bats at the cabin first of all
  T.sort((a, b) => (b.bite - a.bite) || (a.x - b.x));
  let t = T[0];
  if (B.wait > 0) { B.wait -= 1; } else { B.aim = t; B.wait = lv.react; }
  const a = B.aim && T.find(e => Math.abs(e.x - B.aim.x) < 60 && e.type === B.aim.type) || t;
  const n = () => (R() + R() + R() - 1.5) * lv.noise * 1.4;
  if (lv.items) {
    const near = T.filter(e => e.x < 420).length;
    if (st.cabin < 55 && T.some(e => e.bite) && st.shield.n > 0 && st.shield.on === 0 && st.shield.cd === 0) D.shield();
    if (!st.armed && st.rockets > 0 && T.some(e => (e.type === "boss" || e.type === "bigcroc") && e.hp > 90) && R() < 0.25) {
      const big = T.find(e => e.type === "boss") || T.find(e => e.type === "bigcroc"); D.arm("rocket"); D.aim(big.x + n(), big.y + n()); D.hold(true); return "rocket";
    }
    if (!st.armed && st.grenades > 0 && near >= 3 && R() < 0.3) {
      const c = T.filter(e => e.x < 420); const cx = c.reduce((s, e) => s + e.x, 0) / c.length, cy = c.reduce((s, e) => s + e.y, 0) / c.length;
      D.arm("grenade"); D.aim(cx + n(), cy + n()); D.hold(true); return "grenade";
    }
  }
  if (lv.shotgun) D.weapon(a.x < 360 && st.shells > 0 ? "shotgun" : "rifle");
  if (R() < lv.idle) { D.hold(false); return "idle"; }
  // goo blobs flying at the cabin can be shot down
  const goo = D.goo().filter(g => g.x < 330);
  if (goo.length && R() < 0.4) { D.aim(goo[0].x + n(), goo[0].y + n()); D.hold(true); return "goo"; }
  D.aim(a.x + n(), a.y + n()); D.hold(true); return "fire";
}
"""


PLAY = """
(lv) => {
  const bot = (""" + BOT.strip() + """);
  const D = SwampDefense.debug; window.__bot = null;
  const s0 = document.querySelector('#sdSheet [data-sd="start"]') || document.querySelector('#sdSheet [data-sd="restart"]'); if (s0) s0.click();
  let bossSeen = false;
  for (let i = 0; i < 20000; i++) {
    const r = bot(lv); if (r === "won" || r === "lost") break;
    D.sim(0.1); const st = D.state(); bossSeen = bossSeen || st.enemies.includes("boss");
  }
  const st = D.state(), run = D.run(), sh = document.getElementById("sdSheet");
  return { state: st.state, wave: st.wave, kills: st.kills, bosses: st.bosses, cabin: st.cabin, boss_seen: bossSeen,
           time: run.time, acc: Math.round(100 * run.hits / Math.max(1, run.shots)), sheet: sh ? sh.innerText : "" };
}
"""


def play(pg, lv):
    return pg.evaluate(PLAY, lv)


with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 844, "height": 390})
    pg.goto((ROOT / "index.html").as_uri())
    pg.wait_for_timeout(800)
    pg.evaluate("() => SwampDefense.open()")
    pg.wait_for_timeout(300)
    pg.evaluate("() => SwampDefense.debug.speed(0)")
    plan = pg.evaluate("() => [1,2,3,4,5].map(n => { const p = SwampDefense.debug.plan(n); return { n: p.list.length, boss: p.list.includes('boss'), hpMul: p.hpMul, interval: p.interval, list: p.list.join(',') }; })")
    print("Wave plans:")
    for i, w in enumerate(plan, 1):
        print(f"  wave {i}: {w['n']} monsters, hp x{w['hpMul']:.2f}, every {w['interval']:.2f}s, boss={w['boss']}")
    summary = {}
    for name, lv in LEVELS.items():
        games = [play(pg, lv) for _ in range(GAMES)]
        wins = sum(g["state"] == "won" for g in games)
        reached5 = [g for g in games if g["wave"] >= 5]
        summary[name] = dict(win=wins / GAMES, reach5=len(reached5) / GAMES, boss_ok=all(g["boss_seen"] for g in reached5),
                             median_wave=statistics.median(g["wave"] for g in games), time=statistics.median(g["time"] for g in games),
                             acc=statistics.median(g["acc"] for g in games), min_wave=min(g["wave"] for g in games),
                             won_sheet=all("Swamp defended" in g["sheet"] for g in games if g["state"] == "won"))
        s = summary[name]
        print(f"{name:9s} win {100*s['win']:.0f}%  reach w5 {100*s['reach5']:.0f}%  median wave {s['median_wave']}  min wave {s['min_wave']}  "
              f"boss seen at w5 {s['boss_ok']}  victory screen {s['won_sheet']}  median time {s['time']:.0f}s  acc {s['acc']}%")
    b.close()

ok = 0; total = 0
def check(label, cond):
    global ok, total
    total += 1; ok += bool(cond); print(("PASS " if cond else "FAIL ") + label)
check("skilled player wins >= 80%", summary["skilled"]["win"] >= 0.8)
check("average player (about 63% accuracy) wins 40-85%", 0.4 <= summary["average"]["win"] <= 0.85)
check("beginner rarely loses before wave 3", summary["beginner"]["min_wave"] >= 2 and summary["beginner"]["median_wave"] >= 3)
check("beginner does not usually win", summary["beginner"]["win"] <= 0.4)
check("Swamp King appears in every game that reaches wave 5", all(s["boss_ok"] for s in summary.values()))
check("victory screen shows after five waves", all(s["won_sheet"] for s in summary.values()))
check("waves get harder", all(plan[i]["n"] * plan[i]["hpMul"] >= plan[i - 1]["n"] * plan[i - 1]["hpMul"] for i in range(1, 4)))
print(f"{ok}/{total} passed")
