# Request time limits and pending requests across wallet switches (PR #18).
# Simulated Worker; no real Worker, D1 or wallet. The 15 s limit is shortened to 600 ms
# through the page's test hook (window.__savoTestRequestTimeoutMs).
import json, sys, os, time
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1])
A = "klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; B = "klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
script = {"queue": []}; seen = []
def P(level=1, stone=0, **kw):
    d = {"level": level, "xp": 0, "wins": 0, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
         "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
         "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
         "miners": {"stone": stone, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1},
         "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
    d.update(kw); return d
def mine_ok(version, stone):
    return ("POST", "mine", 200, {"ok": True, "version": version, "miners": {"stone": stone, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1},
            "miningStats": {"actions": 1, "total": 1}, "drops": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0}})
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/" in u:
        path = u.split("/api/player/")[1]
        base = json.loads(req.post_data).get("baseVersion") if req.method == "PUT" else None
        seen.append((req.method, path, base, req.headers.get("authorization", "")[-4:]))
        for i, (m, suffix, status, body) in enumerate(script["queue"]):
            if m == req.method and path == suffix:
                script["queue"].pop(i)
                return route.fulfill(status=status, content_type="application/json", body=json.dumps(body))
        return route.fulfill(status=500, content_type="application/json", body=json.dumps({"ok": False, "error": "unscripted"}))
    return route.continue_() if u.startswith("file://") else route.abort()
def q(*items): script["queue"].extend(items)
results = []
def ok(name, cond):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name)
INIT = """localStorage.clear(); localStorage.setItem('savoLegendsV2', JSON.stringify({level:3,wins:4}));
window.__savoTestRequestTimeoutMs = 600;
// window.__hang[key] = method: that request never answers, but it honours AbortController.
// window.__late[key] = {method, ms}: that request answers, but only after ms.
window.__hang = {}; window.__late = {};
const __f = window.fetch;
window.fetch = async (u, o) => {
  const method = (o && o.method) || 'GET';
  const hk = Object.keys(window.__hang).find(k => String(u).includes(k) && window.__hang[k] === method);
  if (hk) { delete window.__hang[hk]; window.__hung = (window.__hung || 0) + 1;
    return new Promise((res, rej) => { if (o && o.signal) o.signal.addEventListener('abort', () => { window.__aborted = (window.__aborted || 0) + 1; rej(new DOMException('aborted', 'AbortError')); }); }); }
  const lk = Object.keys(window.__late).find(k => String(u).includes(k) && window.__late[k].method === method);
  if (lk) { const d = window.__late[lk]; delete window.__late[lk]; const r = await __f(u, o); await new Promise(res => setTimeout(res, d.ms)); return r; }
  return __f(u, o);
};"""
with sync_playwright() as p:
    b = p.chromium.launch()
    def fresh_page():
        seen.clear(); script["queue"].clear()
        pg = b.new_page(); pg.route("**/*", handle); pg.on("dialog", lambda d: d.accept())
        pg.add_init_script(INIT); pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(300)
        return pg
    def sign_in(pg, w, version, progress):
        q(("GET", "progress", 200, {"ok": True, "progress": progress, "version": version}))
        return pg.evaluate(f"savoSyncProgress('{w}','{w}')")
    vk = lambda w: f"localStorage.getItem('savoProgressVersion:{w}')"
    log = "document.getElementById('mineLog').textContent"

    # 1. A hung upload ends by timeout; the page keeps working and no server progress is lost
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4, stone=100))
    pg.evaluate("window.__hang['/progress'] = 'PUT'; state.potions = 0; save()"); pg.wait_for_timeout(3000 + 900)
    ok("hung upload: aborted by the time limit", pg.evaluate("window.__aborted") == 1)
    ok("hung upload: nothing applied, version unchanged", pg.evaluate("state.level") == 4 and pg.evaluate(vk(A)) == "5")
    q(mine_ok(6, 101))
    pg.evaluate("savoServerMine()"); pg.wait_for_timeout(300)
    ok("hung upload: lock released, mining works afterwards", pg.evaluate("state.miners.stone") == 101 and pg.evaluate(vk(A)) == "6")
    q(("PUT", "progress", 409, {"ok": False, "version": 8, "progress": P(level=7, stone=150)}))
    pg.evaluate("state.relics = 0; save()"); pg.wait_for_timeout(3500)
    ok("hung upload: newer server progress still loads afterwards (nothing lost)", pg.evaluate("state.level") == 7 and pg.evaluate("state.miners.stone") == 150 and pg.evaluate(vk(A)) == "8")
    pg.close()

    # 2. A hung action ends by timeout and reports a connection problem
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4))
    pg.evaluate("window.__hang['hero/upgrade'] = 'POST'")
    t0 = time.time(); pg.evaluate("savoServer.upgradeHero('Zarion')"); took = time.time() - t0
    ok("hung action: aborted by the time limit and treated as a network error",
       pg.evaluate("window.__aborted") == 1 and took < 5 and "Connection problem" in pg.evaluate("document.getElementById('heroTrainingLog').textContent"))
    ok("hung action: nothing applied", pg.evaluate("state.heroLevels.Zarion") == 1 and pg.evaluate(vk(A)) in (None, "5"))
    pg.close()

    # 3. Hung mining for A, switch to B, B can mine at once; A's request never touches B
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4, stone=100))
    pg.evaluate("window.__hang['/mine'] = 'POST'; void savoServerMine()"); pg.wait_for_timeout(150)
    sign_in(pg, B, 2, P(level=2, stone=5))
    q(mine_ok(3, 6))
    pg.evaluate("savoServerMine()"); pg.wait_for_timeout(300)
    ok("hung mining on A: B can mine right after the switch", pg.evaluate("state.miners.stone") == 6 and pg.evaluate(vk(B)) == "3")
    ok("hung mining on A: B's mining used B's session", any(m == "POST" and path == "mine" and auth == B[-4:] for m, path, _, auth in seen))
    pg.wait_for_timeout(900)
    ok("hung mining on A: when it times out, B's progress and version are untouched",
       pg.evaluate("window.__aborted") == 1 and pg.evaluate("state.miners.stone") == 6 and pg.evaluate(vk(B)) == "3" and pg.evaluate(vk(A)) == "5")
    q(mine_ok(4, 7))
    pg.evaluate("savoServerMine()"); pg.wait_for_timeout(300)
    ok("hung mining on A: the old request's end did not break B's mining", pg.evaluate("state.miners.stone") == 7)
    pg.close()

    # 4. Late (not hung) mining answer for A after switching to B never modifies B
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4, stone=100))
    q(mine_ok(9, 999))
    pg.evaluate("window.__late['/mine'] = {method: 'POST', ms: 400}; void savoServerMine()"); pg.wait_for_timeout(100)
    sign_in(pg, B, 2, P(level=2, stone=5)); pg.wait_for_timeout(700)
    ok("late A mining answer after switch: B untouched", pg.evaluate("state.miners.stone") == 5 and pg.evaluate(vk(B)) == "2"
       and pg.evaluate(f"JSON.parse(localStorage.getItem('savoLegendsV2:wallet:{B}')).miners.stone") == 5)
    pg.close()

    # 5. Hung guest link: lock held until the time limit, no second link, then released cleanly
    pg = fresh_page()
    sign_in(pg, A, 0, None)
    q(("GET", "progress", 200, {"ok": True, "progress": None, "version": 0}),
      ("GET", "progress", 200, {"ok": True, "progress": None, "version": 0}))
    pg.evaluate("window.__hang['/progress'] = 'PUT'; void (window.__claim = savoClaimGuestProgress())"); pg.wait_for_timeout(150)
    ok("hung link: lock is held", pg.evaluate("savoIsClaiming()"))
    ok("hung link: a second link is refused", "already being linked" in pg.evaluate("savoClaimGuestProgress()"))
    sw = pg.evaluate(f"(()=>{{try{{savoBeginWalletSession('{B}');return 'switched'}}catch(e){{return e.message}}}})()")
    ok("hung link: wallet switch refused while pending", "being linked" in sw and pg.evaluate("savoActiveWallet()") == A)
    msg = pg.evaluate("window.__claim")
    ok("hung link: ends after the time limit with nothing linked", "Nothing was linked" in msg and pg.evaluate("window.__aborted") == 1)
    ok("hung link: lock released", not pg.evaluate("savoIsClaiming()"))
    ok("hung link: wallet's own state restored, mark cleared after server confirms nothing saved",
       pg.evaluate("state.level") == 1 and pg.evaluate("localStorage.getItem('savoLegendsV2_guestClaimedBy')") is None)
    sign_in(pg, B, 2, P(level=2))
    ok("hung link: switching wallets works afterwards", pg.evaluate("savoActiveWallet()") == B and pg.evaluate("state.level") == 2)
    pg.close()

    # 6. Hung link where the confirmation GET also hangs: mark is kept (cannot prove nothing was saved)
    pg = fresh_page()
    sign_in(pg, A, 0, None)
    q(("GET", "progress", 200, {"ok": True, "progress": None, "version": 0}))
    pg.evaluate("window.__hang['/progress'] = 'PUT'; void (window.__claim = savoClaimGuestProgress())"); pg.wait_for_timeout(150)
    pg.evaluate("window.__hang['/progress'] = 'GET'")
    msg = pg.evaluate("window.__claim")
    ok("hung link + hung check: lock released after two time limits", not pg.evaluate("savoIsClaiming()") and pg.evaluate("window.__aborted") == 2)
    ok("hung link + hung check: mark kept so the same guest progress cannot go to a second wallet",
       pg.evaluate("localStorage.getItem('savoLegendsV2_guestClaimedBy')") == A)
    pg.close()
    b.close()
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
