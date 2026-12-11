"""SAVO Crystals prototype: a match-3 practice game inlined in index.html (opened from its home card).

   python3 tests/browser/savo_crystals.py <repo folder> [screenshot folder]
"""
import json, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
SHOTS = Path(sys.argv[2]) if len(sys.argv) > 2 else None
ok_n = 0; total = 0
def ok(label, cond, extra=""):
    global ok_n, total
    total += 1; ok_n += bool(cond); print(("PASS " if cond else "FAIL ") + label + ("" if cond else f"  {extra}"))

# a board with no matches and one possible move (bottom right), so it never needs a shuffle
BASE = "(() => { for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) SavoCrystals.setCell(x, y, (x + 2 * y) % 6); SavoCrystals.setCell(4, 6, 0); SavoCrystals.setCell(5, 5, 0); })()"

def runs(board):
    n = 0
    for y in range(7):
        for x in range(5):
            a = board[y][x][:1]
            if a.isdigit() and a == board[y][x+1][:1] == board[y][x+2][:1]: n += 1
    for x in range(7):
        for y in range(5):
            a = board[y][x][:1]
            if a.isdigit() and a == board[y+1][x][:1] == board[y+2][x][:1]: n += 1
    return n

with sync_playwright() as p:
    b = p.chromium.launch()
    for vw, vh, label in [(390, 844, "portrait"), (844, 390, "landscape")]:
        pg = b.new_page(viewport={"width": vw, "height": vh}); errs = []; calls = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("request", lambda r: calls.append(r.url))
        pg.goto((ROOT / "index.html").as_uri()); pg.wait_for_timeout(900)
        pg.evaluate("() => { localStorage.clear(); localStorage.setItem('other', 'keep'); location.reload(); }"); pg.wait_for_timeout(900)
        pg.click(".kgCard.c5"); pg.wait_for_timeout(300)
        ok(f"[{label}] the SAVO Crystals card on the home screen opens the game", pg.evaluate("() => SavoCrystals.isOpen()"))
        S = lambda js: pg.evaluate("() => SavoCrystals." + js)
        ok(f"[{label}] the level map shows world 1 (50 levels, level 1 open) and 10 world tabs", pg.locator("#scRoot .sc-lvl").count() == 50 and pg.locator("#scRoot .sc-lvl:not([disabled])").count() == 1 and pg.locator("#scRoot .sc-tab").count() == 10)
        if SHOTS: pg.screenshot(path=str(SHOTS / f"map_{label}.png"))
        S("play(1)"); S("speed(0)"); S("sim(2)")
        st = S("state()")
        ok(f"[{label}] level 1 starts with a full 7x7 board, 20 moves and no ready-made matches", len(st["board"]) == 7 and all(c != "." for r in st["board"] for c in r) and st["moves"] == 20 and runs(st["board"]) == 0)
        b1 = st["board"]; S("play(1)"); S("sim(2)")
        ok(f"[{label}] the same level always deals the same board (fair for everyone)", S("state()")["board"] == b1)
        mv = S("findMove()"); S(f"swap({mv[0]}, {mv[1]}, {mv[2]}, {mv[3]})"); S("sim(4)")
        st = S("state()")
        ok(f"[{label}] a matching swap scores, uses one move and refills the board", st["score"] > 0 and st["moves"] == 19 and not st["busy"] and all(c != "." for r in st["board"] for c in r) and runs(st["board"]) == 0, st)
        if SHOTS: pg.screenshot(path=str(SHOTS / f"play_{label}.png"))
        # a swap with no match goes back and costs nothing
        S("play(1)"); S("sim(2)"); pg.evaluate(BASE); S("sim(.5)")
        before = S("state()"); S("swap(0, 0, 1, 0)"); S("sim(2)"); after = S("state()")
        ok(f"[{label}] a swap with no match slides back and costs no move", after["moves"] == before["moves"] and after["board"] == before["board"])
        # 4 in a row makes a line blaster
        pg.evaluate(BASE); S("setCell(0, 3, 0)"); S("setCell(1, 3, 0)"); S("setCell(3, 3, 0)"); S("setCell(2, 4, 0)"); S("setCell(2, 3, 5)"); S("sim(.2)")
        S("swap(2, 3, 2, 4)"); S("sim(.5)")
        bd = S("state()")["board"]
        ok(f"[{label}] four in a row makes a line blaster", any(c.endswith("h") for r in bd for c in r), bd)
        S("sim(3)")
        # 5 in a row makes a SAVO bomb, and swapping it clears every crystal of that colour
        pg.evaluate(BASE)
        for x in (0, 1, 3, 4): S(f"setCell({x}, 5, 2)")
        S("setCell(2, 6, 2)"); S("setCell(2, 5, 4)"); S("sim(.2)")
        S("swap(2, 5, 2, 6)"); S("sim(.5)")
        bd = S("state()")["board"]
        ok(f"[{label}] five in a row makes a SAVO bomb", any(c == "S" for r in bd for c in r), bd)
        S("sim(3)")
        bd = S("state()")["board"]; pos = [(x, y) for y in range(7) for x in range(7) if bd[y][x] == "S"]
        if pos:
            x, y = pos[0]; nx, ny = (x + 1, y) if x < 6 else (x - 1, y)
            col = bd[ny][nx][:1]; sc = S("state()")["score"]
            S(f"swap({x}, {y}, {nx}, {ny})"); S("sim(.25)")
            mid = S("state()")["board"]
            ok(f"[{label}] swapping a SAVO bomb clears every crystal of that colour", not any(c[:1] == col for r in mid for c in r if c not in (".", "#", "S")) and S("state()")["score"] > sc, (col, mid))
            S("sim(4)")
        else:
            ok(f"[{label}] swapping a SAVO bomb clears every crystal of that colour", False, "no bomb")
        # stones break when a match is next to them
        S("play(6)") if S("progress()")["unlocked"] >= 6 else None
        pg.evaluate("() => { const p = SavoCrystals.progress(); p.unlocked = 6; localStorage.setItem('savoCrystals.v1', JSON.stringify(p)); }")
        pg.reload(); pg.wait_for_timeout(900); S("open()"); S("speed(0)"); S("play(6)"); S("sim(2)")
        st = S("state()"); stones = st["left"]["stone"]
        ok(f"[{label}] level 6 has stone blocks to break", stones == 6 and sum(c == "#" for r in st["board"] for c in r) == 6)
        for _ in range(12):
            mv = S("findMove()")
            if not mv: break
            S(f"swap({mv[0]}, {mv[1]}, {mv[2]}, {mv[3]})"); S("sim(4)")
            if S("state()")["left"]["stone"] < stones or S("state()")["state"] != "play": break
        # pickaxe on a stone always breaks it
        st = S("state()")
        if st["state"] == "play" and st["left"]["stone"] == stones:
            sx, sy = next((x, y) for y in range(7) for x in range(7) if st["board"][y][x] == "#")
            S(f"boost('pick', {sx}, {sy})"); S("sim(3)")
        ok(f"[{label}] a match or a pickaxe next to/on a stone breaks it and counts for the goal", S("state()")["left"]["stone"] < stones)
        tools0 = S("progress()")["tools"]
        # winning saves stars, opens the next level and pays practice coins
        S("play(1)"); S("sim(1)"); S("win()"); pg.wait_for_timeout(100)
        prog = S("progress()"); txt = pg.inner_text("#sc_card")
        ok(f"[{label}] winning a level saves stars, opens the next one and pays practice coins", prog["stars"].get("1") == 3 and prog["unlocked"] >= 2 and prog["coins"] > 0 and "cleared!" in txt, (prog, txt[:80]))
        if SHOTS: pg.screenshot(path=str(SHOTS / f"win_{label}.png"))
        # running out of moves loses the level
        S("play(2)"); S("sim(1)"); S("setMoves(1)"); mv = S("findMove()"); S(f"swap({mv[0]}, {mv[1]}, {mv[2]}, {mv[3]})"); S("sim(5)")
        ok(f"[{label}] running out of moves before the goals ends the level", S("state()")["state"] == "lost" and "Out of moves" in pg.inner_text("#sc_card"))
        # boosters spend the booster, not money; off on the daily board
        S("play(1)"); S("sim(1)"); n = S("progress()")["tools"]["pick"]; S("boost('pick', 3, 3)"); S("sim(3)")
        ok(f"[{label}] the pickaxe uses one booster", S("progress()")["tools"]["pick"] == n - 1 and not S("state()")["busy"])
        S("play(1, true)"); S("sim(2)"); d1 = S("state()")["board"]
        ok(f"[{label}] the daily board is the same for everyone today and boosters are off", S("state()")["daily"] and pg.locator('#scRoot [data-tool="pick"]').is_disabled())
        S("play(1, true)"); S("sim(2)")
        ok(f"[{label}] the daily board deals the same crystals again", S("state()")["board"] == d1)
        if SHOTS: pg.screenshot(path=str(SHOTS / f"daily_{label}.png"))
        prog = json.loads(pg.evaluate("() => localStorage.getItem('savoCrystals.v1')"))
        ok(f"[{label}] progress is saved only on this phone, other stored data is untouched", prog["v"] == 1 and pg.evaluate("() => localStorage.getItem('other')") == "keep")
        code = pg.evaluate("() => document.getElementById('savoCrystalsCode').textContent")
        ok(f"[{label}] the game code makes no network calls (no fetch, no XHR, no wallet)", not any(k in code for k in ("fetch(", "XMLHttpRequest", "WebSocket", "klever", "/api/")))
        S("map()"); pg.click("#sc_card [data-a=exit]"); pg.wait_for_timeout(200)
        ok(f"[{label}] Back to SAVO LEGENDS closes the game and shows the home screen", not pg.evaluate("() => SavoCrystals.isOpen()") and pg.locator(".kgCard.c4").is_visible())
        ok(f"[{label}] no page errors", not errs, errs[:3])
        pg.close()
    b.close()
print(f"{ok_n}/{total} passed")
