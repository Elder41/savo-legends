"""SAVO Fighting Legends "Rotate screen" (owner approval 2026-12-14, test branch only): wallet browsers such as Klever Wallet
keep the page upright, so the game stayed on "Turn your phone sideways". The upright screen now has a Rotate screen button:
the same game opens turned 90 degrees in a frame and is played holding the phone sideways. Taps on the cards, FIGHT, the
joystick and the buttons land where the player sees them. A phone that does turn shows the game normally, and the button
never shows in landscape. Nothing about wallets, payments or rewards is involved.
   python3 tests/browser/fighting_rotate.py <repo folder> [screenshot folder]"""
import sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
URL = "file://" + REPO + "/fighting.html"
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
def route(r, q): return r.continue_() if q.url.startswith("file://") else r.abort()

def screen_xy(fr, sel, W):
    """centre of an element inside the turned frame, in screen pixels: frame point (x, y) is shown at (W - y, x)"""
    x, y = fr.evaluate(f"(() => {{ const r = document.querySelector('{sel}').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }})()")
    return W - y, x

with sync_playwright() as p:
    b = p.chromium.launch()
    # landscape: no button, no message
    pg = b.new_page(viewport={"width": 844, "height": 390}); pg.route("**/*", route)
    pg.goto(URL); pg.wait_for_timeout(600)
    ok("[landscape] no turn message and no Rotate screen button", not pg.is_visible("#rotate") and not pg.is_visible("#rotBtn"))
    pg.close()

    for name, W, H in [("iPhone", 390, 844), ("SE", 375, 667), ("Pro Max", 430, 932)]:
        pg = b.new_page(viewport={"width": W, "height": H}, device_scale_factor=2 if SHOTS else 1, has_touch=False); pg.route("**/*", route)
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(URL); pg.wait_for_timeout(600)
        bb = pg.locator("#rotBtn").bounding_box()
        ok(f"[{name}] upright: the turn message shows the Rotate screen button, fully on screen, 44 px+ tall",
           pg.is_visible("#rotate") and bb and bb["y"] >= 0 and bb["y"] + bb["height"] <= H and bb["height"] >= 44 and "Rotate screen" in pg.inner_text("#rotBtn"))
        if SHOTS and name == "iPhone": pg.screenshot(path=os.path.join(SHOTS, "rotate_1_button.png"))
        pg.click("#rotBtn"); pg.wait_for_timeout(1500)
        fr = pg.frame_locator("#rotFrame"); f = pg.frames[1] if len(pg.frames) > 1 else None
        ok(f"[{name}] the game opens in a turned frame", f is not None and pg.locator("body > *").count() == 1)
        box = pg.evaluate("(() => { const r = document.getElementById('rotFrame').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
        ok(f"[{name}] the frame covers the whole screen {box}", [round(v) for v in box] == [0, 0, W, H])
        f.wait_for_timeout(900)
        inner = f.evaluate("[innerWidth, innerHeight, matchMedia('(orientation:landscape)').matches, document.title]")
        ok(f"[{name}] inside, the game sees a landscape screen {inner}", inner[:3] == [H, W, True] and inner[3] == "SAVO Fighting Legends")
        ok(f"[{name}] inside: no turn message, no button, team select shown", not f.is_visible("#rotate") and not f.is_visible("#rotBtn") and f.is_visible("#select"))
        ok(f"[{name}] the outer copy stopped drawing", pg.evaluate("document.getElementById('cv') === null"))
        # tap the cards and FIGHT where the player sees them
        for i in "KBJTL":
            x, y = screen_xy(f, f'.card[data-id="{i}"]', W); pg.mouse.click(x, y); pg.wait_for_timeout(60)
        picked = f.evaluate("[...document.querySelectorAll('.card.sel .no')].map(e => e.textContent).join('')")
        ok(f"[{name}] tapping the cards on the turned screen picks them in order ({picked})", picked == "12345")
        if SHOTS and name == "iPhone": pg.screenshot(path=os.path.join(SHOTS, "rotate_2_select.png"))
        x, y = screen_xy(f, "#fightBtn", W); pg.mouse.click(x, y); pg.wait_for_timeout(2500)
        ok(f"[{name}] tapping FIGHT starts the fight", f.evaluate("SFL.G.mode") == "fight")
        # joystick: the player's 'right' is screen 'down' when holding the phone sideways
        x, y = screen_xy(f, "#joy", W)
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x, y + 40, steps=4); pg.wait_for_timeout(80)
        mx, my = f.evaluate("[SFL.input.mx, SFL.input.my]")
        ok(f"[{name}] joystick pushed towards the player's right moves right ({mx:.2f}, {my:.2f})", mx > 0.5 and abs(my) < 0.3)
        pg.mouse.move(x, y - 40, steps=4); pg.wait_for_timeout(80)
        mx = f.evaluate("SFL.input.mx")
        ok(f"[{name}] and towards the player's left moves left ({mx:.2f})", mx < -0.5)
        pg.mouse.move(x - 40, y, steps=4); pg.wait_for_timeout(80)
        my = f.evaluate("SFL.input.my")
        ok(f"[{name}] and towards the player's bottom crouches ({my:.2f})", my > 0.5)
        pg.mouse.up(); pg.wait_for_timeout(80)
        ok(f"[{name}] releasing the joystick stops", f.evaluate("SFL.input.mx") == 0)
        x, y = screen_xy(f, "#bPunch", W); pg.mouse.move(x, y); pg.mouse.down(); pg.wait_for_timeout(60)
        down = f.evaluate("document.getElementById('bPunch').classList.contains('down')"); pg.mouse.up()
        ok(f"[{name}] tapping PUNCH where it is seen presses it", down)
        if SHOTS and name == "iPhone": pg.wait_for_timeout(400); pg.screenshot(path=os.path.join(SHOTS, "rotate_3_fight.png"))
        ok(f"[{name}] 'SAVO Legends' links leave the frame", f.evaluate("[...document.querySelectorAll('a[href=\"index.html\"]')].every(a => a.target === '_top')"))
        # a phone that does turn afterwards (Safari): the frame fills the screen without turning
        pg.set_viewport_size({"width": H, "height": W}); pg.wait_for_timeout(600)
        box = pg.evaluate("(() => { const r = document.getElementById('rotFrame').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
        ok(f"[{name}] after the phone turns, the frame fills the screen unturned {box}", [round(v) for v in box] == [0, 0, H, W] and f.evaluate("SFL.G.mode") == "fight")
        ok(f"[{name}] no page errors", not errs)
        if errs: print(errs)
        pg.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
