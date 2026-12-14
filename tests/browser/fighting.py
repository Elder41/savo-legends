# SAVO Fighting Legends practice prototype (fighting.html, owner request 2026-12-13).
# Separate page: no payments, no rewards, index.html untouched.
#   python3 tests/browser/fighting.py .
import sys, os, time
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
# put both fighters back in guard with full health and freeze the computer, so a test is not spoiled by a
# stray hit or by a knockout that sends the round to its KO / intro pause (where buttons do nothing)
CALM = ("(() => { const a = SFL.active(0), r = SFL.active(1); for (const f of [a, r]) { f.state = 'idle'; f.move = null; f.queued = null; f.stun = 0; f.inv = 0; f.y = 0; f.vy = 0; f.kb = 0; f.hp = f.maxHp; }"
        " r.ai = {t: 9, hold: {mx: 0, block: false, down: false}, combo: 0}; SFL.G.slow = 0; SFL.G.hitstop = 0; })()")
def pose_feet(path):
    """(middle of the feet, bottom row) of a pose picture: the game swaps poses around these points."""
    import numpy as np
    from PIL import Image
    A = np.array(Image.open(path).convert("RGBA"))[..., 3] > 128
    ys, xs = np.where(A); y1 = ys.max(); cols = np.where(A[y1 - 50:y1 + 1].any(0))[0]
    return (cols.min() + cols.max()) / 2, y1
def calm(pg):
    pg.wait_for_function("SFL.G.phase === 'fight'", timeout=8000); pg.evaluate(CALM)
URL = "file://" + REPO + "/fighting.html"
def page(b, w=844, h=390):
    pg = b.new_page(viewport={"width": w, "height": h}, has_touch=True, is_mobile=True)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.route("**/*", lambda r, q: r.continue_() if q.url.startswith("file://") else r.abort())
    return pg, errs
with sync_playwright() as p:
    b = p.chromium.launch()
    # 1. eight full matches at once, computer against computer, at high speed
    runs = [(sd, "normal") for sd in range(1, 7)] + [(7, "easy"), (8, "hard")]; pages = []
    for seed, diff in runs:
        pg, errs = page(b); pg.goto(URL + f"?auto=1&speed=8&seed={seed}&diff={diff}"); pages.append((seed, diff, pg, errs))
    t0 = time.time()
    while time.time() - t0 < 240 and any(pg.evaluate("SFL.G.mode") != "result" for _, _, pg, _ in pages): time.sleep(1)
    wins = {0: 0, 1: 0}
    for seed, diff, pg, errs in pages:
        st = pg.evaluate("({mode:SFL.G.mode,w:SFL.G.winner,kos:SFL.G.kos,bout:SFL.G.bout,t:SFL.G.stats.time})")
        done = st["mode"] == "result" and pg.is_visible("#result")
        if done and diff == "normal": wins[st["w"]] += 1
        ok(f"seed {seed} ({diff}): full 5-vs-5 fight ends, winner KO'd all 5 ({st['kos']}, {st['bout']} rounds, {round(st['t'])}s), no errors",
           done and st["kos"][st["w"]] == 5 and st["kos"][1 - st["w"]] < 5 and st["bout"] >= 5 and not errs)
        if errs: print(errs[:3])
        pg.close()
    ok(f"both sides can win even fights (left {wins[0]}, right {wins[1]} of 6)", wins[0] >= 1 and wins[1] >= 1)
    # 2. team select, touch controls, HUD
    pg, errs = page(b)
    pg.goto(URL + "?seed=9&rival=RKBJT"); pg.wait_for_timeout(500)
    ok("official temple arena picture is used (1920x1080)", pg.evaluate("[SFL.BG.ready, SFL.BG.img.naturalWidth, SFL.BG.img.naturalHeight]") == [True, 1920, 1080])
    ok("select: 6 original fighters, FIGHT locked until 5 are picked", pg.locator(".card").count() == 6 and pg.is_disabled("#fightBtn"))
    # owner 2026-12-14: the official SAVO coin logo on the loading and main screens, exactly as it is, FIGHTING LEGENDS under it
    import hashlib
    sha = lambda f: hashlib.sha256(open(REPO + "/assets/branding/" + f, "rb").read()).hexdigest()
    ok("the first logo upload is still there, untouched (savo-fighting-legends-logo 2.jpg)", sha("savo-fighting-legends-logo 2.jpg") == "81d892dc5192236f600833810873d9f4b969682167f000c5f6450b665dd6a15e")
    ok("the logo in the game is the owner's picture byte for byte (savo-logo-oficial.jpg)", sha("savo-logo-oficial.jpg") == "fbe7e161b488ef89446fc96d42ea63d2d62e535804092e0da15cd90c5f099096")
    pg.wait_for_function("SFL.G.loaded === true", timeout=10000); pg.wait_for_timeout(600)
    lg = pg.evaluate("""(() => { const i = document.getElementById('brandSel'), r = i.getBoundingClientRect(), t = i.nextElementSibling;
      return { src: i.getAttribute('src'), nat: [i.naturalWidth, i.naturalHeight], ratio: r.width / r.height, under: t.textContent, below: t.getBoundingClientRect().top >= r.bottom - 1, filter: getComputedStyle(i).filter, gone: !document.getElementById('loading') }; })()""")
    ok(f"main screen shows the official SAVO logo with FIGHTING LEGENDS under it {lg}", lg["src"] == "assets/branding/savo-logo-oficial.jpg" and lg["nat"] == [707, 709] and abs(lg["ratio"] - 707 / 709) < 0.02 and lg["under"] == "FIGHTING LEGENDS" and lg["below"] and lg["filter"] == "none")
    ok("the loading screen closes once the pictures are in", lg["gone"])
    pg.wait_for_function("Object.values(SFL.PORTRAITS).every(i => i.complete && i.naturalWidth > 0)", timeout=8000)
    ok("12 portrait pictures load (320x320), one per fighter and one per rival", pg.evaluate("Object.keys(SFL.PORTRAITS).sort().join() + ' ' + Object.values(SFL.PORTRAITS).map(i => i.naturalWidth + 'x' + i.naturalHeight).join()") == "B,B2,J,J2,K,K2,L,L2,R,R2,T,T2 " + ",".join(["320x320"] * 12))
    cd = pg.evaluate("[...document.querySelectorAll('.card')].map(card => [card.dataset.id, card.querySelector('canvas').dataset.pic])")
    ok(f"select cards (big) show each fighter's portrait picture {cd}", len(cd) == 6 and all(i == p for i, p in cd))
    for i in "KBJTL": pg.tap(f'.card[data-id="{i}"]')
    ok("select: order numbers 1-5 shown, Muay Thai left out", pg.evaluate("[...document.querySelectorAll('.card.sel .no')].map(e=>e.textContent).join('')") == "12345" and not pg.is_disabled("#fightBtn"))
    pg.tap("#fightBtn"); pg.wait_for_timeout(1900)
    ok("each round lasts 99 seconds", pg.evaluate("SFL.G.clock") > 96 and int(pg.inner_text("#clockTxt")) >= 97)
    hd = pg.evaluate("[[SFL.active(0).def.id, document.getElementById('porL').dataset.pic], ...[...document.querySelectorAll('#teamL canvas')].map((c, j) => [SFL.G.teams[0][j].def.id, c.dataset.pic])]")
    ok(f"HUD top (medium) and team list (small) show the portrait pictures {hd}", len(hd) == 6 and all(i == p for i, p in hd))
    rd = pg.evaluate("[document.getElementById('porR').dataset.pic, ...[...document.querySelectorAll('#teamR canvas')].map(c => c.dataset.pic)]")
    rw = pg.evaluate("[SFL.active(1).def.id + '2', ...SFL.G.teams[1].map(f => f.def.id + '2')]")
    ok(f"the rivals show their own portrait pictures in the HUD top and team list {rd}", rd == rw and len(rd) == 6)
    ok("fight starts: HUD names, Karate vs Muay Thai advantage shown", pg.inner_text("#nameL") == "KENJI" and pg.inner_text("#nameR") == "ARTHIT" and "Striking beats Clinch" in pg.inner_text("#adv"))
    x0 = pg.evaluate("SFL.active(0).x")
    jb = pg.locator("#joy").bounding_box(); cx, cy = jb["x"] + jb["width"] / 2, jb["y"] + jb["height"] / 2
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 60, cy, steps=4); pg.wait_for_timeout(700)
    ok("joystick right walks towards the rival", pg.evaluate("SFL.active(0).x") > x0 + 60)
    pg.mouse.up(); pg.wait_for_timeout(100)
    ok("joystick released: stops", abs(pg.evaluate("SFL.input.mx")) == 0)
    pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx - 60, cy, steps=4); pg.wait_for_timeout(2500); pg.mouse.up()
    jr = pg.locator("#joy").bounding_box(); bl = pg.locator("#bBlock").bounding_box()
    px = pg.evaluate("SFL.active(0).x * (innerHeight / 440)")
    ok(f"walking back stops clear of the joystick (fighter at {round(px)}px, joystick ends {round(jr['x']+jr['width'])}px)", px - 45 > jr["x"] + jr["width"] - 20)
    pg.evaluate("SFL.G.diff='easy'; SFL.active(1).x = SFL.active(0).x + 95; SFL.active(1).state='idle'")
    hp0 = pg.evaluate("SFL.active(1).hp"); hits = 0
    for k in range(8):
        pb = pg.locator("#bPunch").bounding_box(); pg.mouse.move(pb["x"] + 30, pb["y"] + 30); pg.mouse.down(); pg.wait_for_timeout(60); pg.mouse.up(); pg.wait_for_timeout(170)
    ok("Punch button damages the rival", pg.evaluate("SFL.active(1).hp") < hp0)
    ok("Kenji's guard, punch, kick, hit, elbow, knee, special (1024x1024) and knockdown (1152x1024) pictures load", pg.evaluate("['guard','punch','kick','hit','down','elbow','knee','special'].map(k => [SFL.SPRITES.K[k].naturalWidth, SFL.SPRITES.K[k].naturalHeight])") == [[1024, 1024]] * 4 + [[1152, 1024], [1024, 1024], [1024, 1024], [1024, 1024]])
    pg.wait_for_timeout(500)
    calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")   # punching distance, not elbow range
    poses = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'idle'; SFL.press('punch');
      for (let i = 0; i < 40; i++) { seen.add(SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    g = pose_feet(REPO + "/assets/fighting/marcus_01_guardia.png")
    for k in ["02_punch", "03_hit", "06_elbow"]:
        f = pose_feet(REPO + f"/assets/fighting/marcus_{k}.png")
        ok(f"marcus_{k} lines up with the guard: feet middle {f[0]:.0f} vs {g[0]:.0f}, floor {f[1]} vs {g[1]} (no jump)", abs(f[0] - g[0]) <= 25 and abs(f[1] - g[1]) <= 2)
    import glob
    from PIL import Image as _I
    bad = []
    for pth in sorted(glob.glob(REPO + "/assets/fighting/*_0*.png")):
        h = _I.open(pth).height; fl = pose_feet(pth)[1]
        if abs((h - 50) - fl) > 2: bad.append((pth.split("/")[-1], h, fl))
    ok(f"every pose picture has its floor 50 px above its bottom edge ({bad})", bad == [])
    import numpy as _np
    def ankle(pth, up=70):
        al = _np.asarray(_I.open(pth))[..., 3]; xs = _np.nonzero(al[al.shape[0] - 50 - up] > 128)[0]; return (xs.min() + xs.max()) / 2
    ak, ae = ankle(REPO + "/assets/fighting/marcus_07_knee.png"), ankle(REPO + "/assets/fighting/marcus_05_kick.png")
    fs = pose_feet(REPO + "/assets/fighting/marcus_09_special.png")
    ok(f"marcus_09_special has the feet middle at the picture's middle ({fs[0]:.0f} vs 750), so it lines up with the guard", abs(fs[0] - 750) <= 25)
    fu = pose_feet(REPO + "/assets/fighting/marcus_08_uppercut.png")
    ok(f"marcus_08_uppercut keeps the feet middle of the guard ({fu[0]:.0f} vs {g[0]:.0f})", abs(fu[0] - g[0]) <= 25)
    ok(f"Marcus's knee stands on the same ankle as his kick ({ak:.0f} vs {ae:.0f}), so he does not slide", abs(ak - ae) <= 8)
    ok("Marcus's guard, punch, hit and elbow pictures load (1024x1024)", pg.evaluate("['guard','punch','hit','elbow'].map(k => [SFL.SPRITES.B[k].naturalWidth, SFL.SPRITES.B[k].naturalHeight])") == [[1024, 1024]] * 4)
    ok("Lucía's guard, punch, kick, hit and elbow pictures load (1024x1024)", pg.evaluate("['guard','punch','kick','hit','elbow'].map(k => [SFL.SPRITES.J[k].naturalWidth, SFL.SPRITES.J[k].naturalHeight])") == [[1024, 1024]] * 5)
    le = pose_feet(REPO + "/assets/fighting/lucia_06_elbow.png")
    ok(f"lucia_06_elbow lines up with her guard: feet middle {le[0]:.0f}, floor {le[1]} (no jump)", abs(le[0] - 512) <= 25 and abs(le[1] - 974) <= 2)
    lh = pose_feet(REPO + "/assets/fighting/lucia_04_hit.png")
    ok(f"lucia_04_hit lines up with her guard: feet middle {lh[0]:.0f}, floor {lh[1]} (no jump)", abs(lh[0] - 512) <= 25 and abs(lh[1] - 974) <= 2)
    def back_ankle(pth):   # middle of the back leg 74 px above the floor, left half of the picture only
        al = _np.asarray(_I.open(pth))[..., 3]; xs = _np.nonzero(al[al.shape[0] - 50 - 74, :450] > 128)[0]; return (xs.min() + xs.max()) / 2
    lk, lg = back_ankle(REPO + "/assets/fighting/lucia_03_kick.png"), back_ankle(REPO + "/assets/fighting/lucia_01_guardia.png")
    ok(f"Lucía's kick stands on her guard's back foot ({lk:.0f} vs {lg:.0f}), so she does not slide", abs(lk - lg) <= 10)
    lq = back_ankle(REPO + "/assets/fighting/lucia_07_knee.png")
    ok(f"Lucía's knee stands on her guard's back foot ({lq:.0f} vs {lg:.0f}), so she does not slide", abs(lq - lg) <= 10)
    ok("Lucía's knee picture loads (1024x1084, taller because she stands up)", pg.evaluate("[SFL.SPRITES.J.knee.naturalWidth, SFL.SPRITES.J.knee.naturalHeight]") == [1024, 1084])
    lp = pose_feet(REPO + "/assets/fighting/lucia_02_punch.png")
    ok(f"lucia_02_punch lines up with her guard: feet middle {lp[0]:.0f}, floor {lp[1]} (no jump)", abs(lp[0] - 512) <= 25 and abs(lp[1] - 974) <= 2)
    fl = pose_feet(REPO + "/assets/fighting/lucia_01_guardia.png")
    ok(f"lucia_01_guardia stands like the other guards: feet middle {fl[0]:.0f}, floor {fl[1]} (512, 974)", abs(fl[0] - 512) <= 2 and abs(fl[1] - 974) <= 2)
    # owner 2026-12-14: the six rivals use recoloured copies of the approved poses; the six fighters keep theirs untouched
    names = {"K": "kenji", "B": "marcus", "J": "lucia", "T": "mina", "L": "bruno", "R": "rayan"}
    rivals = {"K": "daiki", "B": "dex", "J": "ana", "T": "jae", "L": "goran", "R": "arthit"}
    pp = pg.evaluate("SFL.ROSTER.map(d => [d.id, d.sprite.poses, d.sprite.portrait, d.alt.sprite.poses, d.alt.sprite.portrait, d.sprite.charH === d.alt.sprite.charH && d.sprite.feet === d.alt.sprite.feet])")
    ok("the six fighters still use their own approved PNG pictures", all(all(v.startswith(f"assets/fighting/{names[i]}_") and v.endswith(".png") for v in list(m.values()) + [mp]) for i, m, mp, _, _, _ in pp))
    ok("each rival (Daiki, Dex, Ana, Jae, Goran, Arthit) has the same poses as its fighter, in its own WebP pictures", all(sorted(m) == sorted(r) and all(r[k] == m[k].replace(names[i], rivals[i]).replace(".png", ".webp") for k in m) and rp == f"assets/fighting/{rivals[i]}_portrait.webp" and same for i, m, mp, r, rp, same in pp))
    pg.wait_for_function("Object.values(SFL.SPRITES).every(s => Object.values(s).every(i => i.complete && i.naturalWidth > 0))", timeout=15000)
    dims = pg.evaluate("Object.fromEntries(Object.entries(SFL.SPRITES).map(([k, s]) => [k, Object.fromEntries(Object.entries(s).map(([p, i]) => [p, [i.naturalWidth, i.naturalHeight]]))]))")
    bad = [(i, k) for i in names for k in dims[i] if dims[i + "2"].get(k) != dims[i][k]]
    ok(f"all 51 rival pictures load, each the same size as the fighter's picture (same place on the floor) {bad}", not bad and sum(len(dims[i + "2"]) for i in names) == 51)
    ok("Daiki keeps his current special effect (no crystal look from Kenji)", pg.evaluate("(() => { const K = SFL.ROSTER[0]; return Object.assign({}, K, K.alt).fxStyle == null && K.fxStyle === 'crystal'; })()"))
    ok(f"Kenji shows the punch picture while punching, then the guard again ({poses})", "punch:attack" in poses and "guard:idle" in poses)
    pg.wait_for_timeout(600)
    calm(pg); pg.evaluate("SFL.active(0).x = SFL.active(1).x - 300")
    poses = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'idle'; SFL.press('kick');
      for (let i = 0; i < 50; i++) { seen.add(SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Kenji shows the kick picture while kicking ({poses})", "kick:attack" in poses and "guard:idle" in poses)
    pg.wait_for_timeout(600)
    calm(pg)
    poses = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'hit'; f.stun = 0.3;
      for (let i = 0; i < 40; i++) { seen.add(SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Kenji shows the hit picture when he is hit, then the guard again ({poses})", "hit:hit" in poses and "guard:idle" in poses)
    pg.wait_for_timeout(400)
    calm(pg)
    poses = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'down'; f.stun = 0.5;
      for (let i = 0; i < 90; i++) { seen.add(SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Kenji lies on the floor in the knockdown picture, then gets up ({poses})", "down:down" in poses and any(p.startswith("guard:") for p in poses))
    # elbows and knees up close (owner request)
    pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 70 * a.dir; r.state='hit'; r.stun=2; r.ai=null; a.state='idle'; a.stun=0; a.combo=0"); pg.wait_for_timeout(120)
    ok("up close the buttons read ELBOW and KNEE", pg.inner_text("#bPunch b") == "ELBOW" and pg.inner_text("#bKick b") == "KNEE")
    hp1 = pg.evaluate("SFL.active(1).hp"); pg.evaluate("SFL.press('punch')"); pg.wait_for_timeout(40)
    ok("Punch up close throws an elbow", pg.evaluate("SFL.active(0).move") == "elbow")
    eposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set();
      for (let i = 0; i < 20; i++) { seen.add(SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Kenji shows the elbow picture while throwing an elbow ({eposes})", "elbow:attack" in eposes)
    pg.wait_for_timeout(100)
    pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 70 * a.dir; r.state='hit'; r.stun=2; a.state='idle'"); pg.evaluate("SFL.press('kick')"); pg.wait_for_timeout(40)
    ok("Kick up close throws a knee", pg.evaluate("SFL.active(0).move") == "knee")
    kposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set();
      for (let i = 0; i < 20; i++) { seen.add(SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Kenji shows the knee picture while throwing a knee ({kposes})", "knee:attack" in kposes)
    pg.wait_for_timeout(150)
    ok("elbow and knee hit the rival", pg.evaluate("SFL.active(1).hp") < hp1)
    pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 130 * a.dir; r.state='idle'; a.state='idle'"); pg.wait_for_timeout(120)
    ok("at a distance they are PUNCH and KICK again", pg.inner_text("#bPunch b") == "PUNCH" and pg.inner_text("#bKick b") == "KICK")
    pg.wait_for_timeout(900)
    # combo limit: the 6th hit in a row knocks the rival down; no more hits until they are up
    calm(pg)
    for attempt in range(2):   # a second try if the punch was swallowed (e.g. a frame where the round state was still settling)
        if attempt: calm(pg)
        pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 90 * a.dir; r.state='hit'; r.stun=1; r.ai=null; r.hp=900; a.combo=5; a.state='idle'; a.stun=0")
        pg.evaluate("SFL.press('punch')")
        try: pg.wait_for_function("SFL.active(1).state === 'down'", timeout=1500); break
        except Exception: pass
    st = pg.evaluate("[SFL.active(0).combo, SFL.active(1).state, SFL.active(1).hp]")
    ok(f"6th hit in a row knocks the rival down and the count restarts (rival {st[1]}, count {st[0]})", st[0] == 0 and st[1] == "down" and "6 HIT" in pg.inner_text("#comboL") and "Knockdown" in pg.inner_text("#comboL"))
    pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 90 * a.dir; a.state='idle'"); pg.evaluate("SFL.press('punch')"); pg.wait_for_timeout(200)
    ok("a fighter on the ground cannot be hit: the combo ends", pg.evaluate("SFL.active(1).hp") == st[2])
    pg.wait_for_timeout(1300)
    # a blocked hit ends the combo (owner saw a 7-hit combo: block after getting up kept the count)
    calm(pg)
    pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 95 * a.dir; r.dir = -a.dir; r.state='idle'; r.inv=0; r.stun=0; r.y=0; r.ai={t:5,hold:{mx:0,block:true,down:false},combo:0}; a.combo=5; a.state='idle'; a.stun=0")
    pg.evaluate("SFL.press('punch')"); pg.wait_for_timeout(200)
    ok("a blocked hit ends the combo", pg.evaluate("SFL.active(0).combo") == 0)
    pg.evaluate("SFL.active(1).ai=null"); pg.wait_for_timeout(500)
    pg.evaluate("SFL.active(0).meter = 0"); pg.evaluate("SFL.press('special')"); pg.wait_for_timeout(80)
    ok("Special does nothing while the bar is not full", pg.evaluate("SFL.active(0).move") != "special")
    calm(pg); pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 300 * a.dir; a.meter = 100"); pg.evaluate("SFL.press('special')"); pg.wait_for_timeout(60)
    ok("Special works with a full bar and empties it", pg.evaluate("SFL.active(0).move") == "special" and pg.evaluate("SFL.active(0).meter") == 0)
    sposes, kfx = pg.evaluate("""async () => { const f = SFL.active(0), seen = [], fx = { trail: false, burst: false, mt: 0 };
      for (let i = 0; i < 70 && f.state === 'attack'; i++) { const p = SFL.spriteOf(f).pose; if (seen[seen.length - 1] !== p) seen.push(p);
        fx.trail = fx.trail || !!(f.fxTrail && f.fxTrail.length); fx.burst = fx.burst || !!f.fxBurst; fx.mt = Math.max(fx.mt, f.mt); await new Promise(r => requestAnimationFrame(r)); } return [seen, fx]; }""")
    ok(f"Kenji's Crystal Roundhouse draws its crystal effects (after-images, final shard burst) {kfx}", kfx["trail"] and kfx["burst"])
    ok("the special keeps its damage and timing (effects are drawing only)", pg.evaluate("JSON.stringify(SFL.MOVES.special)") == '{"t0":0.16,"hits":[0.24,0.38,0.54],"t2":0.98,"dmg":100,"range":180,"stun":0.32,"push":90,"meter":0,"y":125,"dash":440}')
    ok("only Kenji has the crystal look among the fighters with pictures", [d["id"] for d in pg.evaluate("SFL.ROSTER.filter(d => d.fxStyle).map(d => ({id: d.id}))")] == ["K"])
    ok(f"Kenji's special shows roundhouse, punch, roundhouse ({sposes})", "special" in sposes and "punch" in sposes and sposes.index("special") < sposes.index("punch"))
    pg.wait_for_timeout(800)
    # buttons fade when a fighter stands behind them, and come back when it leaves
    pg.evaluate("SFL.active(0).state='idle'; SFL.active(1).x = 600")
    pg.evaluate("SFL.active(0).x = 90; SFL.fadeCtls()")
    thru = pg.evaluate("[...document.querySelectorAll('.ctl.thru')].map(e=>e.id)")
    ok(f"a fighter at the left edge fades the buttons in front of it ({thru})", "bTag" in thru and "bSpecial" not in thru and "bKick" not in thru)
    pg.evaluate("const m = innerWidth / 2 * 440 / innerHeight; SFL.active(0).state = SFL.active(1).state = 'idle'; SFL.active(0).x = m - 70; SFL.active(1).x = m + 70; SFL.fadeCtls()")
    thru2 = pg.evaluate("[...document.querySelectorAll('.ctl.thru')].map(e=>e.id)")
    ok(f"with the fighters in the middle no button is faded ({thru2})", thru2 == [])
    a0 = pg.evaluate("SFL.G.act[0]"); pg.evaluate("SFL.active(0).state='idle'; SFL.G.tagCd[0]=0")
    tagged = pg.evaluate("SFL.tryTag(0)")
    ok("Tag swaps in the next fighter and starts a cooldown", tagged and pg.evaluate("SFL.G.act[0]") != a0 and pg.evaluate("SFL.G.tagCd[0]") > 5)
    ok("Tag button shows the cooldown", pg.is_visible("#tagCd"))
    pg.wait_for_timeout(600); calm(pg)
    mposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"after the tag Marcus fights with his own pictures, punch included ({mposes})", "Marcus:punch" in mposes and "Marcus:guard" in mposes)
    pg.wait_for_timeout(300); calm(pg)
    mposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'hit'; f.stun = 0.3;
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Marcus shows his hit picture when he is hit ({mposes})", "Marcus:hit" in mposes)
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    mposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Marcus throws his elbow up close with the elbow picture ({mposes})", "Marcus:elbow:elbow" in mposes)
    ok("Marcus's knockdown picture loads (1152x1024)", pg.evaluate("[SFL.SPRITES.B.down.naturalWidth, SFL.SPRITES.B.down.naturalHeight]") == [1152, 1024])
    ok("Marcus's kick picture loads (1024x1064, taller so his hair fits)", pg.evaluate("[SFL.SPRITES.B.kick.naturalWidth, SFL.SPRITES.B.kick.naturalHeight]") == [1024, 1064])
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(0).x = SFL.active(1).x - 300 * SFL.active(0).dir")
    mposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Marcus kicks with his kick picture ({mposes})", "Marcus:kick" in mposes)
    ok("Marcus's knee picture loads (1024x1064, like his kick)", pg.evaluate("[SFL.SPRITES.B.knee.naturalWidth, SFL.SPRITES.B.knee.naturalHeight]") == [1024, 1064])
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    mposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Marcus throws his knee up close with the knee picture ({mposes})", "Marcus:knee:knee" in mposes)
    ok("Marcus's uppercut picture loads (1024x1064)", pg.evaluate("[SFL.SPRITES.B.uppercut.naturalWidth, SFL.SPRITES.B.uppercut.naturalHeight]") == [1024, 1064])
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 300 * a.dir; a.meter = 100"); pg.evaluate("SFL.press('special')"); pg.wait_for_timeout(30)
    sposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = [];
      for (let i = 0; i < 90 && f.state === 'attack'; i++) { const p = SFL.spriteOf(f).pose; if (seen[seen.length - 1] !== p) seen.push(p); await new Promise(r => requestAnimationFrame(r)); } return seen; }""")
    ok(f"Marcus's Thunder Rush shows punch, uppercut, lightning straight ({sposes})", [p for p in sposes if p != "guard"] == ["punch", "uppercut", "special"])
    ok("Marcus's lightning straight picture loads (1500x1024, wide for the long arm)", pg.evaluate("[SFL.SPRITES.B.special.naturalWidth, SFL.SPRITES.B.special.naturalHeight]") == [1500, 1024])
    pg.wait_for_timeout(300); calm(pg)
    mposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'down'; f.downT = 0.5;
      for (let i = 0; i < 90; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Marcus lies on the floor in his knockdown picture, then gets up ({mposes})", "Marcus:down:down" in mposes and any(p.startswith("Marcus:guard:") for p in mposes))
    pg.wait_for_timeout(1500); calm(pg); pg.evaluate("SFL.active(0).state='idle'; SFL.G.tagCd[0]=0"); pg.evaluate("SFL.tryTag(0)"); pg.wait_for_timeout(600); calm(pg)
    pg.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"after the next tag Lucía fights with her guard and punch pictures ({lposes})", "Lucía:punch" in lposes and "Lucía:guard" in lposes)
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 300 * SFL.active(0).dir")
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Lucía kicks with her kick picture ({lposes})", "Lucía:kick" in lposes)
    pg.wait_for_timeout(300); calm(pg)
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'hit'; f.stun = 0.3;
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Lucía shows her hit picture when she is hit ({lposes})", "Lucía:hit" in lposes)
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Lucía throws her elbow up close with the elbow picture ({lposes})", "Lucía:elbow:elbow" in lposes)
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Lucía throws her knee up close with the knee picture ({lposes})", "Lucía:knee:knee" in lposes)
    ok("Lucía's grab picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.J.grab.naturalWidth, SFL.SPRITES.J.grab.naturalHeight]") == [1024, 1024])
    lgp = pose_feet(REPO + "/assets/fighting/lucia_08_grab.png")
    ok(f"lucia_08_grab lines up with her guard: feet middle {lgp[0]:.0f}, floor {lgp[1]} (no jump)", abs(lgp[0] - 512) <= 25 and abs(lgp[1] - 974) <= 2)
    pg.wait_for_timeout(300); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 90 * SFL.active(0).dir")
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('grab');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Lucía grabs with her grab picture ({lposes})", "Lucía:grab:grab" in lposes)
    pg.wait_for_timeout(600); calm(pg); pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 300 * a.dir; a.meter = 100"); pg.evaluate("SFL.press('special')"); pg.wait_for_timeout(30)
    sposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = [];
      for (let i = 0; i < 90 && f.state === 'attack'; i++) { const p = SFL.spriteOf(f).pose; if (seen[seen.length - 1] !== p) seen.push(p); await new Promise(r => requestAnimationFrame(r)); } return seen; }""")
    ok(f"Lucía's Triangle Lock shows grab, grab, finishing pull ({sposes})", [p for p in sposes if p != "guard"] == ["grab", "special"])
    ok("Lucía's special picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.J.special.naturalWidth, SFL.SPRITES.J.special.naturalHeight]") == [1024, 1024])
    lsp = pose_feet(REPO + "/assets/fighting/lucia_09_special.png")
    ok(f"lucia_09_special lines up with her guard: feet middle {lsp[0]:.0f}, floor {lsp[1]} (no jump)", abs(lsp[0] - 512) <= 25 and abs(lsp[1] - 974) <= 2)
    ok("Lucía's knockdown picture loads (1280x1024, wide because she lies down)", pg.evaluate("[SFL.SPRITES.J.down.naturalWidth, SFL.SPRITES.J.down.naturalHeight]") == [1280, 1024])
    pg.wait_for_timeout(300); calm(pg)
    lposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'down'; f.downT = 0.5;
      for (let i = 0; i < 90; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Lucía lies on the floor in her knockdown picture, then gets up ({lposes})", "Lucía:down:down" in lposes and any(p.startswith("Lucía:guard:") for p in lposes))
    ok("Mina's guard picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.T.guard.naturalWidth, SFL.SPRITES.T.guard.naturalHeight]") == [1024, 1024])
    mg = pose_feet(REPO + "/assets/fighting/mina_01_guardia.png")
    ok(f"mina_01_guardia stands like the other guards: feet middle {mg[0]:.0f}, floor {mg[1]} (512, 974)", abs(mg[0] - 512) <= 2 and abs(mg[1] - 974) <= 2)
    pg.wait_for_timeout(1500); calm(pg); pg.evaluate("SFL.active(0).state='idle'; SFL.G.tagCd[0]=0"); pg.evaluate("SFL.tryTag(0)"); pg.wait_for_timeout(600); calm(pg)
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set();
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"after the next tag Mina stands in her guard picture ({nposes})", "Mina:guard" in nposes)
    pg.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Mina punches with her punch picture ({nposes})", "Mina:punch" in nposes)
    ok("Mina's punch picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.T.punch.naturalWidth, SFL.SPRITES.T.punch.naturalHeight]") == [1024, 1024])
    mp = pose_feet(REPO + "/assets/fighting/mina_02_punch.png")
    ok(f"mina_02_punch lines up with her guard: feet middle {mp[0]:.0f}, floor {mp[1]} (no jump)", abs(mp[0] - 512) <= 25 and abs(mp[1] - 974) <= 2)
    ok("Mina's kick picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.T.kick.naturalWidth, SFL.SPRITES.T.kick.naturalHeight]") == [1024, 1024])
    mk, mgk = back_ankle(REPO + "/assets/fighting/mina_03_kick.png"), back_ankle(REPO + "/assets/fighting/mina_01_guardia.png")
    ok(f"Mina's kick stands on her guard's back foot ({mk:.0f} vs {mgk:.0f}), so she does not slide", abs(mk - mgk) <= 10)
    pg.wait_for_timeout(600); calm(pg)
    pg.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Mina kicks with her kick picture ({nposes})", "Mina:kick" in nposes)
    ok("Mina's hit picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.T.hit.naturalWidth, SFL.SPRITES.T.hit.naturalHeight]") == [1024, 1024])
    mh = pose_feet(REPO + "/assets/fighting/mina_04_hit.png")
    ok(f"mina_04_hit lines up with her guard: feet middle {mh[0]:.0f}, floor {mh[1]} (no jump)", abs(mh[0] - 512) <= 25 and abs(mh[1] - 974) <= 2)
    pg.wait_for_timeout(300); calm(pg)
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'hit'; f.stun = 0.3;
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Mina shows her hit picture when she is hit ({nposes})", "Mina:hit" in nposes)
    ok("Mina's knockdown picture loads (1280x1024, wide because she lies down)", pg.evaluate("[SFL.SPRITES.T.down.naturalWidth, SFL.SPRITES.T.down.naturalHeight]") == [1280, 1024])
    pg.wait_for_timeout(300); calm(pg)
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'down'; f.downT = 0.5;
      for (let i = 0; i < 90; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Mina lies on the floor in her knockdown picture, then gets up ({nposes})", "Mina:down:down" in nposes and any(p.startswith("Mina:guard:") for p in nposes))
    ok("Mina's elbow picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.T.elbow.naturalWidth, SFL.SPRITES.T.elbow.naturalHeight]") == [1024, 1024])
    me = pose_feet(REPO + "/assets/fighting/mina_06_elbow.png")
    ok(f"mina_06_elbow lines up with her guard: feet middle {me[0]:.0f}, floor {me[1]} (no jump)", abs(me[0] - 512) <= 25 and abs(me[1] - 974) <= 2)
    pg.wait_for_timeout(1500); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Mina throws her elbow up close with the elbow picture ({nposes})", "Mina:elbow:elbow" in nposes)
    ok("Mina's knee picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.T.knee.naturalWidth, SFL.SPRITES.T.knee.naturalHeight]") == [1024, 1024])
    mq = back_ankle(REPO + "/assets/fighting/mina_07_knee.png")
    ok(f"Mina's knee stands on her guard's back foot ({mq:.0f} vs {mgk:.0f}), so she does not slide", abs(mq - mgk) <= 10)
    pg.wait_for_timeout(600); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    nposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Mina throws her knee up close with the knee picture ({nposes})", "Mina:knee:knee" in nposes)
    ok("Mina's Tornado Kick picture loads (1400x1024, wide for the long leg)", pg.evaluate("[SFL.SPRITES.T.special.naturalWidth, SFL.SPRITES.T.special.naturalHeight]") == [1400, 1024])
    pg.wait_for_timeout(600); calm(pg); pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 300 * a.dir; a.meter = 100"); pg.evaluate("SFL.press('special')"); pg.wait_for_timeout(30)
    sposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = [];
      for (let i = 0; i < 120 && f.state === 'attack'; i++) { const p = SFL.spriteOf(f).pose; if (seen[seen.length - 1] !== p) seen.push(p); await new Promise(r => requestAnimationFrame(r)); } return seen; }""")
    ok(f"Mina's Tornado Kick shows her flying kick picture ({sposes})", [p for p in sposes if p != "guard"] == ["special"])
    ok("Bruno's guard picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.L.guard.naturalWidth, SFL.SPRITES.L.guard.naturalHeight]") == [1024, 1024])
    bg_ = pose_feet(REPO + "/assets/fighting/bruno_01_guardia.png")
    ok(f"bruno_01_guardia stands like the other guards: feet middle {bg_[0]:.0f}, floor {bg_[1]} (512, 974)", abs(bg_[0] - 512) <= 2 and abs(bg_[1] - 974) <= 2)
    pg.wait_for_timeout(1500); calm(pg); pg.evaluate("SFL.active(0).state='idle'; SFL.G.tagCd[0]=0"); pg.evaluate("SFL.tryTag(0)"); pg.wait_for_timeout(600); calm(pg)
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set();
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"after the next tag Bruno stands in his guard picture ({bposes})", "Bruno:guard" in bposes)
    pg.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno punches with his punch picture ({bposes})", "Bruno:punch" in bposes)
    ok("Bruno's punch picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.L.punch.naturalWidth, SFL.SPRITES.L.punch.naturalHeight]") == [1024, 1024])
    bp = pose_feet(REPO + "/assets/fighting/bruno_02_punch.png")
    ok(f"bruno_02_punch lines up with his guard: feet middle {bp[0]:.0f}, floor {bp[1]} (no jump)", abs(bp[0] - 512) <= 25 and abs(bp[1] - 974) <= 2)
    ok("Bruno's kick picture loads (1024x1084, taller because he stands up)", pg.evaluate("[SFL.SPRITES.L.kick.naturalWidth, SFL.SPRITES.L.kick.naturalHeight]") == [1024, 1084])
    bk, bgk = back_ankle(REPO + "/assets/fighting/bruno_03_kick.png"), back_ankle(REPO + "/assets/fighting/bruno_01_guardia.png")
    ok(f"Bruno's kick stands on his guard's back foot ({bk:.0f} vs {bgk:.0f}), so he does not slide", abs(bk - bgk) <= 10)
    pg.wait_for_timeout(600); calm(pg)
    pg.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno kicks with his kick picture ({bposes})", "Bruno:kick" in bposes)
    bh = pose_feet(REPO + "/assets/fighting/bruno_04_hit.png")
    ok(f"bruno_04_hit lines up with his guard: feet middle {bh[0]:.0f}, floor {bh[1]} (1034 in the taller picture)", abs(bh[0] - 512) <= 25 and abs(bh[1] - 1034) <= 2)
    ok("Bruno's hit picture loads (1024x1084, taller for the head thrown back)", pg.evaluate("[SFL.SPRITES.L.hit.naturalWidth, SFL.SPRITES.L.hit.naturalHeight]") == [1024, 1084])
    pg.wait_for_timeout(300); calm(pg)
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'hit'; f.stun = 0.3;
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno shows his hit picture when he is hit ({bposes})", "Bruno:hit" in bposes)
    ok("Bruno's knockdown picture loads (1400x1024, wide because he lies down)", pg.evaluate("[SFL.SPRITES.L.down.naturalWidth, SFL.SPRITES.L.down.naturalHeight]") == [1400, 1024])
    pg.wait_for_timeout(300); calm(pg)
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'down'; f.downT = 0.5;
      for (let i = 0; i < 90; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno lies on the floor in his knockdown picture, then gets up ({bposes})", "Bruno:down:down" in bposes and any(p.startswith("Bruno:guard:") for p in bposes))
    ok("Bruno's elbow picture loads (1024x1084, taller for the raised arm)", pg.evaluate("[SFL.SPRITES.L.elbow.naturalWidth, SFL.SPRITES.L.elbow.naturalHeight]") == [1024, 1084])
    be = pose_feet(REPO + "/assets/fighting/bruno_06_elbow.png")
    ok(f"bruno_06_elbow lines up with his guard: feet middle {be[0]:.0f}, floor {be[1]} (1034 in the taller picture)", abs(be[0] - 512) <= 25 and abs(be[1] - 1034) <= 2)
    pg.wait_for_timeout(1500); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno throws his elbow up close with the elbow picture ({bposes})", "Bruno:elbow:elbow" in bposes)
    ok("Bruno's knee picture loads (1024x1084, taller because he stands up)", pg.evaluate("[SFL.SPRITES.L.knee.naturalWidth, SFL.SPRITES.L.knee.naturalHeight]") == [1024, 1084])
    bq = back_ankle(REPO + "/assets/fighting/bruno_07_knee.png")
    ok(f"Bruno's knee stands on his guard's back foot ({bq:.0f} vs {bgk:.0f}), so he does not slide", abs(bq - bgk) <= 10)
    pg.wait_for_timeout(600); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno throws his knee up close with the knee picture ({bposes})", "Bruno:knee:knee" in bposes)
    ok("Bruno's grab picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.L.grab.naturalWidth, SFL.SPRITES.L.grab.naturalHeight]") == [1024, 1024])
    ok("Bruno's Mountain Slam picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.L.special.naturalWidth, SFL.SPRITES.L.special.naturalHeight]") == [1024, 1024])
    bsp = pose_feet(REPO + "/assets/fighting/bruno_09_special.png")
    ok(f"bruno_09_special lines up with his guard: feet middle {bsp[0]:.0f}, floor {bsp[1]} (no jump)", abs(bsp[0] - 512) <= 25 and abs(bsp[1] - 974) <= 2)
    bgp = pose_feet(REPO + "/assets/fighting/bruno_08_grab.png")
    ok(f"bruno_08_grab lines up with his guard: feet middle {bgp[0]:.0f}, floor {bgp[1]} (no jump)", abs(bgp[0] - 512) <= 25 and abs(bgp[1] - 974) <= 2)
    pg.wait_for_timeout(600); calm(pg); pg.evaluate("SFL.active(1).x = SFL.active(0).x + 90 * SFL.active(0).dir")
    bposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('grab');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Bruno grabs with his grab picture ({bposes})", "Bruno:grab:grab" in bposes)
    pg.wait_for_timeout(600); calm(pg); pg.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 300 * a.dir; a.meter = 100"); pg.evaluate("SFL.press('special')"); pg.wait_for_timeout(30)
    sposes = pg.evaluate("""async () => { const f = SFL.active(0), seen = [];
      for (let i = 0; i < 120 && f.state === 'attack'; i++) { const p = SFL.spriteOf(f).pose; if (seen[seen.length - 1] !== p) seen.push(p); await new Promise(r => requestAnimationFrame(r)); } return seen; }""")
    ok(f"Bruno's Mountain Slam shows grab, grab, finishing slam ({sposes})", [p for p in sposes if p != "guard"] == ["grab", "special"])
    ok("Rayan's guard picture loads (1024x1024)", pg.evaluate("[SFL.SPRITES.R.guard.naturalWidth, SFL.SPRITES.R.guard.naturalHeight]") == [1024, 1024])
    rg = pose_feet(REPO + "/assets/fighting/rayan_01_guardia.png")
    ok(f"rayan_01_guardia stands like the other guards: feet middle {rg[0]:.0f}, floor {rg[1]} (512, 974)", abs(rg[0] - 512) <= 2 and abs(rg[1] - 974) <= 2)
    ok("Arthit, the rival version of Rayan, stands in his own recoloured guard picture", pg.evaluate("(() => { const s = SFL.spriteOf(SFL.active(1)); return SFL.active(1).def.name === 'Arthit' && !!s && s.pose === 'guard' && s.img.src.endsWith('arthit_01_guardia.webp'); })()"))
    aposes = pg.evaluate("""async () => { const f = SFL.active(1), seen = new Set(); f.ai = null; SFL.G.teams[1].forEach(t => t.ai = null);
      const st = SFL.spriteOf(f); f.state = 'hit'; f.stun = 0.4; for (let i = 0; i < 6; i++) { const s = SFL.spriteOf(f); seen.add(s.pose + ':' + s.img.src.split('/').pop()); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Arthit shows his own hit picture when hit ({aposes})", "hit:arthit_04_hit.webp" in aposes)
    pr, perrs = page(b); pr.goto(URL + "?seed=3"); pr.wait_for_timeout(500)
    for i in "RKBJT": pr.tap(f'.card[data-id="{i}"]')
    pr.tap("#fightBtn"); calm(pr)
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set();
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan first in the team stands in his guard picture ({rposes})", "Rayan:guard" in rposes and not perrs)
    ok("Rayan's portrait picture shows in the HUD top and the team list", pr.evaluate("[document.getElementById('porL').dataset.pic, document.querySelector('#teamL canvas').dataset.pic]") == ["R", "R"])
    ok("Rayan's punch picture loads (1200x1084, wider for the long arm)", pr.evaluate("[SFL.SPRITES.R.punch.naturalWidth, SFL.SPRITES.R.punch.naturalHeight]") == [1200, 1084])
    rp = pose_feet(REPO + "/assets/fighting/rayan_02_punch.png")
    ok(f"rayan_02_punch keeps the feet in the middle: {rp[0]:.0f}, floor {rp[1]} (600, 1034 in the wider picture)", abs(rp[0] - 600) <= 25 and abs(rp[1] - 1034) <= 2)
    calm(pr); pr.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan punches with his punch picture ({rposes})", "Rayan:punch" in rposes and not perrs)
    ok("Rayan's kick picture loads (1400x1024, wide for the arm and the leg)", pr.evaluate("[SFL.SPRITES.R.kick.naturalWidth, SFL.SPRITES.R.kick.naturalHeight]") == [1400, 1024])
    def ankle_from_mid(pth):   # standing ankle 74 px above the floor, measured from the middle of the picture
        al = _np.asarray(_I.open(pth))[..., 3]; w = al.shape[1]; xs = _np.nonzero(al[al.shape[0] - 50 - 74, :w // 2] > 128)[0]; return (xs.min() + xs.max()) / 2 - w / 2
    rk, rgk = ankle_from_mid(REPO + "/assets/fighting/rayan_03_kick.png"), ankle_from_mid(REPO + "/assets/fighting/rayan_01_guardia.png")
    ok(f"Rayan's kick stands on his guard's back foot ({rk:.0f} vs {rgk:.0f} from the middle), so he does not slide", abs(rk - rgk) <= 10)
    calm(pr); pr.evaluate("SFL.active(1).x = SFL.active(0).x + 150 * SFL.active(0).dir")
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan kicks with his kick picture ({rposes})", "Rayan:kick" in rposes and not perrs)
    ok("Rayan's hit picture loads (1024x1024)", pr.evaluate("[SFL.SPRITES.R.hit.naturalWidth, SFL.SPRITES.R.hit.naturalHeight]") == [1024, 1024])
    rh = pose_feet(REPO + "/assets/fighting/rayan_04_hit.png")
    ok(f"rayan_04_hit lines up with his guard: feet middle {rh[0]:.0f}, floor {rh[1]} (no jump)", abs(rh[0] - 512) <= 25 and abs(rh[1] - 974) <= 2)
    pr.wait_for_timeout(300); calm(pr)
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'hit'; f.stun = 0.3;
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan shows his hit picture when he is hit ({rposes})", "Rayan:hit" in rposes and not perrs)
    ok("Rayan's knockdown picture loads (1400x1024, wide because he lies down)", pr.evaluate("[SFL.SPRITES.R.down.naturalWidth, SFL.SPRITES.R.down.naturalHeight]") == [1400, 1024])
    pr.wait_for_timeout(300); calm(pr)
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); f.state = 'down'; f.downT = 0.5;
      for (let i = 0; i < 90; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + f.state); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan lies on the floor in his knockdown picture, then gets up ({rposes})", "Rayan:down:down" in rposes and any(p.startswith("Rayan:guard:") for p in rposes) and not perrs)
    ok("Rayan's elbow picture loads (1024x1024)", pr.evaluate("[SFL.SPRITES.R.elbow.naturalWidth, SFL.SPRITES.R.elbow.naturalHeight]") == [1024, 1024])
    re_ = pose_feet(REPO + "/assets/fighting/rayan_06_elbow.png")
    ok(f"rayan_06_elbow lines up with his guard: feet middle {re_[0]:.0f}, floor {re_[1]} (no jump)", abs(re_[0] - 512) <= 25 and abs(re_[1] - 974) <= 2)
    pr.wait_for_timeout(1500); calm(pr); pr.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('punch');
      for (let i = 0; i < 30; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan throws his elbow up close with the elbow picture ({rposes})", "Rayan:elbow:elbow" in rposes and not perrs)
    ok("Rayan's knee picture loads (1024x1084, taller because he stands up)", pr.evaluate("[SFL.SPRITES.R.knee.naturalWidth, SFL.SPRITES.R.knee.naturalHeight]") == [1024, 1084])
    rq = ankle_from_mid(REPO + "/assets/fighting/rayan_07_knee.png")
    ok(f"Rayan's knee stands on his guard's back foot ({rq:.0f} vs {rgk:.0f} from the middle), so he does not slide", abs(rq - rgk) <= 10)
    pr.wait_for_timeout(600); calm(pr); pr.evaluate("SFL.active(1).x = SFL.active(0).x + 70 * SFL.active(0).dir")
    rposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = new Set(); SFL.press('kick');
      for (let i = 0; i < 40; i++) { seen.add(f.def.name + ':' + SFL.spriteOf(f).pose + ':' + (f.move || '')); await new Promise(r => requestAnimationFrame(r)); } return [...seen]; }""")
    ok(f"Rayan throws his knee up close with the knee picture ({rposes})", "Rayan:knee:knee" in rposes and not perrs)
    ok("Rayan's Elbow Storm picture loads (1400x1084, wide and tall for the high kick)", pr.evaluate("[SFL.SPRITES.R.special.naturalWidth, SFL.SPRITES.R.special.naturalHeight]") == [1400, 1084])
    rs = ankle_from_mid(REPO + "/assets/fighting/rayan_08_special.png")
    ok(f"Rayan's high kick stands on his guard's back foot ({rs:.0f} vs {rgk:.0f} from the middle), so he does not slide", abs(rs - rgk) <= 10)
    pr.wait_for_timeout(600); calm(pr); pr.evaluate("const a=SFL.active(0), r=SFL.active(1); r.x = a.x + 300 * a.dir; a.meter = 100"); pr.evaluate("SFL.press('special')"); pr.wait_for_timeout(30)
    sposes = pr.evaluate("""async () => { const f = SFL.active(0), seen = [];
      for (let i = 0; i < 120 && f.state === 'attack'; i++) { const p = SFL.spriteOf(f).pose; if (seen[seen.length - 1] !== p) seen.push(p); await new Promise(r => requestAnimationFrame(r)); } return seen; }""")
    ok(f"Rayan's Elbow Storm shows elbow, knee, finishing high kick ({sposes})", [p for p in sposes if p != "guard"] == ["elbow", "knee", "special"] and not perrs)
    pr.close()
    # owner 2026-12-14: team select fits small phones (iPhone SE) and the notch side margins: six cards in one row, FIGHT visible without scrolling
    for (w, h, inset) in [(667, 375, 0), (844, 390, 0), (932, 430, 0), (844, 390, 47), (932, 430, 59)]:
        ps, _ = page(b, w, h); ps.goto(URL); ps.wait_for_timeout(200)
        if inset: ps.evaluate(f"document.documentElement.style.setProperty('--sl','{inset}px'); document.documentElement.style.setProperty('--sr','{inset}px')")
        ps.wait_for_timeout(200)
        sl = ps.evaluate("""(() => { const c = [...document.querySelectorAll('.card')].map(e => e.getBoundingClientRect()), f = document.getElementById('fightBtn').getBoundingClientRect();
          return { rows: new Set(c.map(r => Math.round(r.top))).size, w: Math.round(c[0].width), left: c[0].left, right: c[5].right, fight: f.bottom }; })()""")
        ok(f"{w}x{h} (side margin {inset}): select shows the six fighters in one row and FIGHT without scrolling {sl}", sl["rows"] == 1 and sl["left"] >= 0 and sl["right"] <= w and sl["fight"] <= h)
        # owner 2026-12-14: easier reading on iPhone SE; nothing sliced on any size (bottom edge fades, FIGHT stays clear of the fade)
        lt = ps.evaluate("""(() => { const fs = q => parseFloat(getComputedStyle(document.querySelector(q)).fontSize), bad = [];
          document.querySelectorAll('.card p, .card p *').forEach(e => { if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1) bad.push(e.textContent.slice(0, 16)); });
          document.querySelectorAll('#select .logo, #select .hint, .card, #select .row, #select .how').forEach(e => { const r = e.getBoundingClientRect(); if (r.left < -0.5 || r.right > innerWidth + 0.5) bad.push('x:' + e.className); });
          const s = document.getElementById('select'); s.scrollTop = s.scrollHeight; const last = s.querySelector('a.btn').getBoundingClientRect().bottom; s.scrollTop = 0;
          return { card: [fs('.card p small'), fs('.card p em')], btn: [fs('.seg button'), fs('.btn')], bad, fightClear: document.getElementById('fightBtn').getBoundingClientRect().bottom <= innerHeight - 14, lastClear: last <= innerHeight - 14 }; })()""")
        ok(f"{w}x{h} (side margin {inset}): no text cut, FIGHT and the last line clear of the bottom fade {lt}", not lt["bad"] and lt["fightClear"] and lt["lastClear"])
        if w == 667: ok(f"iPhone SE: bigger card text (10 px) and buttons (14/15 px) {lt}", lt["card"] == [10, 10] and lt["btn"] == [14, 15])
        if w > 700: ok(f"{w}x{h}: card text and buttons keep their size (9 px, 13/14 px)", lt["card"] == [9, 9] and lt["btn"] == [13, 14])
        if (w, inset) == (844, 0): ok("iPhone 13 size without margins keeps the same card size (128 px)", sl["w"] == 128)
        if (w, inset) == (932, 0): ok("Pro Max size without margins keeps the same card size (132 px)", sl["w"] == 132)
        ps.close()
    # controls: inside the screen and not on top of each other
    def boxes():
        return pg.evaluate("[...document.querySelectorAll('#controls .ctl')].map(e=>{const r=e.getBoundingClientRect();return [e.id,r.left,r.top,r.right,r.bottom]})")
    for (w, h) in [(844, 390), (667, 375), (932, 430), (1280, 720)]:
        pg.set_viewport_size({"width": w, "height": h}); pg.wait_for_timeout(250)
        bx = boxes(); inside = all(l >= 0 and t >= 0 and r <= w + 0.5 and bt <= h + 0.5 for _, l, t, r, bt in bx)
        over = [(a[0], c[0]) for i, a in enumerate(bx) for c in bx[i + 1:] if a[1] < c[3] - 2 and c[1] < a[3] - 2 and a[2] < c[4] - 2 and c[2] < a[4] - 2]
        ok(f"{w}x{h}: 7 controls on screen, none overlapping {over}", len(bx) == 7 and inside and not over)
        lb = pg.evaluate("[parseFloat(getComputedStyle(document.querySelector('.ctl b')).fontSize), (() => { const e = document.getElementById('bPunch'), t = e.style.transition; e.style.transition = 'none'; e.classList.add('thru'); const o = getComputedStyle(e).opacity; e.classList.remove('thru'); e.style.transition = t; return +o; })()]")
        ok(f"{w}x{h}: control labels {lb[0]} px, see-through over a fighter {lb[1]}", lb == ([13, 0.5] if w <= 700 else [12, 0.32]))
        # owner 2026-12-14: the pause button keeps its look but takes taps in a 44x44 square (or bigger) around it
        pz = pg.evaluate("""(() => { const r = document.getElementById('pauseBtn').getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          return [Math.round(r.width), Math.round(r.height), [[-21,-21],[21,-21],[-21,21],[21,21],[0,-21],[0,21],[-21,0],[21,0]].every(([dx, dy]) => { const e = document.elementFromPoint(cx + dx, cy + dy); return !!e && !!e.closest('#pauseBtn'); })]; })()""")
        ok(f"{w}x{h}: pause button looks the same ({pz[0]}x{pz[1]}) and takes taps in a 44x44 square", pz[:2] == [30, 20] and pz[2])
    pg.set_viewport_size({"width": 390, "height": 844}); pg.wait_for_timeout(250)
    ok("phone upright: asks to turn it sideways", pg.is_visible("#rotate"))
    ok("no page errors", not errs); print(errs[:3]) if errs else None
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
