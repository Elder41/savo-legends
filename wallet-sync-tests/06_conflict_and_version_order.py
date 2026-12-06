# 409 handling and version ordering (PR #18). Simulated Worker; no real Worker, D1 or wallet.
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1])
A = "klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
B = "klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
script = {"queue": []}   # scripted responses: list of (method, path_suffix, status, body)
seen = []                # (method, path, baseVersion)
def P(level=1, wins=0, stone=0, **kw):
    d = {"level": level, "xp": 0, "wins": wins, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
         "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
         "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
         "miners": {"stone": stone, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1},
         "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
    d.update(kw); return d
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/" in u:
        path = u.split("/api/player/")[1]
        base = None
        if req.method == "PUT": base = json.loads(req.post_data).get("baseVersion")
        seen.append((req.method, path, base))
        for i, (m, suffix, status, body) in enumerate(script["queue"]):
            if m == req.method and path == suffix:
                script["queue"].pop(i)
                return route.fulfill(status=status, content_type="application/json", body=json.dumps(body))
        return route.fulfill(status=500, content_type="application/json", body=json.dumps({"ok": False, "error": "unscripted " + req.method + " " + path}))
    return route.continue_() if u.startswith("file://") else route.abort()
def q(*items): script["queue"].extend(items)
results = []
def ok(name, cond):
    results.append(cond); print(("PASS " if cond else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch()
    def fresh_page():
        seen.clear(); script["queue"].clear()
        pg = b.new_page(); pg.route("**/*", handle)
        pg.on("dialog", lambda d: d.accept())
        pg.add_init_script("""localStorage.clear(); localStorage.setItem('savoLegendsV2', JSON.stringify({level:3,wins:4}));
          // Optional per-request delay, to deliver an answer after the wallet has changed.
          const __f = window.fetch; window.__delay = {};
          window.fetch = async (u, o) => { const key = Object.keys(window.__delay).find(k => String(u).includes(k) && (o && o.method || 'GET') === window.__delay[k].method);
            if (key) { const d = window.__delay[key]; delete window.__delay[key]; const r = await __f(u, o); await new Promise(res => setTimeout(res, d.ms)); return r; }
            return __f(u, o); };""")
        pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(300)
        return pg
    def signed_in(pg, version, progress):
        q(("GET", "progress", 200, {"ok": True, "progress": progress, "version": version}))
        return pg.evaluate(f"savoSyncProgress('{A}','{A}')")
    vkey = f"localStorage.getItem('savoProgressVersion:{A}')"

    # 1. 409 with body (newer) -> adopt server progress and version, next upload uses it
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, wins=10, stone=100))
    q(("PUT", "progress", 409, {"ok": False, "error": "Version conflict.", "version": 7, "progress": P(level=6, wins=12, stone=300)}))
    pg.evaluate("state.miners.stone = 50; save()"); pg.wait_for_timeout(3500)
    ok("409+body: server progress adopted", pg.evaluate("state.level") == 6 and pg.evaluate("state.miners.stone") == 300)
    ok("409+body: version 7 accepted and stored", pg.evaluate(vkey) == "7")
    ok("409+body: local copy kept in Local backups", pg.evaluate(f"!!localStorage.getItem('savoLegendsV2_preSyncBackup_{A}')"))
    ok("409+body: player is told", "updated from the server" in pg.evaluate("document.getElementById('playerAuthStatus').textContent"))
    q(("PUT", "progress", 200, {"ok": True, "version": 8}))
    pg.evaluate("state.potions = 0; state.marketOffers=[]; save()"); pg.wait_for_timeout(3500)
    ok("409+body: next upload uses baseVersion 7 and succeeds", ("PUT", "progress", 7) in seen and pg.evaluate(vkey) == "8")
    pg.close()

    # 2. 409 without body -> reconcile with GET
    pg = fresh_page()
    signed_in(pg, 5, P(level=4))
    q(("PUT", "progress", 409, {"ok": False, "error": "Version conflict.", "version": 6}),
      ("GET", "progress", 200, {"ok": True, "progress": P(level=5, wins=3), "version": 6}))
    pg.evaluate("state.miners.stone = 50; save()"); pg.wait_for_timeout(3500)
    ok("409 without body: page reads the server and adopts version 6", pg.evaluate("state.level") == 5 and pg.evaluate(vkey) == "6")
    pg.close()

    # 3. 409 during guest link (force) -> existing rollback kept
    pg = fresh_page()
    signed_in(pg, 0, None)
    q(("GET", "progress", 200, {"ok": True, "progress": None, "version": 0}),
      ("PUT", "progress", 409, {"ok": False, "error": "Version conflict.", "version": 1, "progress": P(level=9)}),
      ("GET", "progress", 200, {"ok": True, "progress": P(level=9), "version": 1}))
    msg = pg.evaluate("savoClaimGuestProgress()")
    ok("guest link 409: reports nothing linked", "Nothing was linked" in msg)
    ok("guest link 409: wallet's own state restored (not guest, not server)", pg.evaluate("state.level") == 1 and pg.evaluate("state.wins") == 0)
    ok("guest link 409: link mark kept because the server has progress", pg.evaluate("localStorage.getItem('savoLegendsV2_guestClaimedBy')") == A)
    ok("guest link 409: sync paused as before (asks to sign in again)", "Sign in again" in msg)
    n = len(seen); pg.evaluate("state.potions = 0; save()"); pg.wait_for_timeout(3500)
    ok("guest link 409: no further uploads while paused", not any(m == "PUT" for m, _, _ in seen[n:]))
    pg.close()

    # 4. Out-of-order / delayed answers never move the version backwards or replace newer progress
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, wins=10, stone=100))
    q(("POST", "battle/start", 200, {"ok": True, "version": 3, "progress": P(level=1, wins=0, stone=0)}))
    pg.evaluate("savoServer.battleStart()"); pg.wait_for_timeout(300)
    ok("old action answer (v3 < v5): progress not replaced", pg.evaluate("state.level") == 4 and pg.evaluate("state.wins") == 10)
    ok("old action answer: stored version stays 5", pg.evaluate(vkey) == "5")
    q(("POST", "mine", 200, {"ok": True, "version": 4, "miners": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}, "miningStats": {"actions": 1, "total": 1}, "drops": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0}}))
    pg.evaluate("savoServerMine()"); pg.wait_for_timeout(300)
    ok("old mining answer (v4 < v5): miners not replaced", pg.evaluate("state.miners.stone") == 100)
    q(("PUT", "progress", 409, {"ok": False, "error": "Version conflict.", "version": 2, "progress": P(level=1)}))
    pg.evaluate("state.potions = 0; save()"); pg.wait_for_timeout(3500)
    ok("old 409 body (v2 < v5): ignored, progress kept", pg.evaluate("state.level") == 4 and pg.evaluate(vkey) == "5")
    q(("PUT", "progress", 200, {"ok": True, "version": 6}))
    pg.evaluate("state.relics = 0; save()"); pg.wait_for_timeout(3500)
    ok("sync not paused after an ignored old answer: upload uses baseVersion 5", ("PUT", "progress", 5) in seen and pg.evaluate(vkey) == "6")
    q(("POST", "hero/upgrade", 200, {"ok": True, "version": 7, "result": {"hero": "Zarion", "level": 2}, "progress": P(level=4, wins=10, stone=100, heroLevels={"Zarion": 2, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1})}))
    pg.evaluate("savoServer.upgradeHero('Zarion')"); pg.wait_for_timeout(300)
    ok("newer action answer (v7) accepted and applied", pg.evaluate(vkey) == "7" and pg.evaluate("state.heroLevels.Zarion") == 2)
    pg.close()

    # 5. Strict version validation: non-number versions are never accepted
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, wins=10, stone=100))
    for bad in ["10", None, 6.5, -1, True, 2**60]:
        q(("POST", "hero/upgrade", 200, {"ok": True, "version": bad, "result": {}, "progress": P(level=1)}))
        pg.evaluate("savoServer.upgradeHero('Zarion')"); pg.wait_for_timeout(250)
    ok("strict: string/null/decimal/negative/boolean/unsafe versions ignored", pg.evaluate("state.level") == 4 and pg.evaluate(vkey) == "5")
    q(("POST", "hero/upgrade", 200, {"ok": True, "version": 6, "result": {}, "progress": [1, 2, 3]}))
    pg.evaluate("savoServer.upgradeHero('Zarion')"); pg.wait_for_timeout(250)
    ok("strict: non-object progress ignored, version not accepted", pg.evaluate("state.level") == 4 and pg.evaluate(vkey) == "5")
    q(("PUT", "progress", 409, {"ok": False, "version": "9", "progress": P(level=9)}),
      ("GET", "progress", 200, {"ok": True, "progress": P(level=8), "version": 9}))
    pg.evaluate("state.potions = 0; save()"); pg.wait_for_timeout(3500)
    ok("strict: 409 with a string version is treated as no body and re-read with GET", pg.evaluate("state.level") == 8 and pg.evaluate(vkey) == "9")
    q(("PUT", "progress", 409, {"ok": False, "version": 12}),
      ("GET", "progress", 200, {"ok": True, "progress": P(level=2), "version": None}))
    pg.evaluate("state.relics = 0; save()"); pg.wait_for_timeout(3500)
    ok("strict: GET with a null version is not applied", pg.evaluate("state.level") == 8 and pg.evaluate(vkey) == "9")
    pg.close()

    # 6. Late answers for wallet A arriving after switching to wallet B
    def switch_to_b(pg, b_version, b_progress):
        q(("GET", "progress", 200, {"ok": True, "progress": b_progress, "version": b_version}))
        return pg.evaluate(f"savoSyncProgress('{B}','{B}')")
    bkey = f"localStorage.getItem('savoProgressVersion:{B}')"
    # 6a. action answer
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, wins=10, stone=100))
    q(("POST", "hero/upgrade", 200, {"ok": True, "version": 9, "result": {}, "progress": P(level=7, wins=50, stone=999)}))
    pg.evaluate("window.__delay['hero/upgrade'] = {method: 'POST', ms: 800}; void savoServer.upgradeHero('Zarion')"); pg.wait_for_timeout(200)
    switch_to_b(pg, 2, P(level=2, wins=1, stone=5)); pg.wait_for_timeout(1200)
    ok("late A action after switch: B progress untouched", pg.evaluate("savoActiveWallet()") == B and pg.evaluate("state.level") == 2 and pg.evaluate("state.miners.stone") == 5)
    ok("late A action after switch: B version stays 2, A version not changed", pg.evaluate(bkey) == "2" and pg.evaluate(vkey) == "5")
    ok("late A action after switch: B local copy has no A data", pg.evaluate(f"JSON.parse(localStorage.getItem('savoLegendsV2:wallet:{B}')).miners.stone") == 5)
    pg.close()
    # 6b. mining answer
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, stone=100))
    q(("POST", "mine", 200, {"ok": True, "version": 9, "miners": {"stone": 777, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}, "miningStats": {"actions": 1, "total": 1}, "drops": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0}}))
    pg.evaluate("window.__delay['/mine'] = {method: 'POST', ms: 800}; void savoServerMine()"); pg.wait_for_timeout(200)
    switch_to_b(pg, 2, P(level=2, stone=5)); pg.wait_for_timeout(1200)
    ok("late A mining after switch: B miners and version untouched", pg.evaluate("state.miners.stone") == 5 and pg.evaluate(bkey) == "2")
    pg.close()
    # 6c. 409 answer to A's upload
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, stone=100))
    q(("PUT", "progress", 409, {"ok": False, "version": 9, "progress": P(level=9, stone=888)}))
    pg.evaluate("window.__delay['/progress'] = {method: 'PUT', ms: 800}; state.potions = 0; save()"); pg.wait_for_timeout(3300)
    switch_to_b(pg, 2, P(level=2, stone=5)); pg.wait_for_timeout(1200)
    ok("late A 409 after switch: B progress and version untouched", pg.evaluate("state.level") == 2 and pg.evaluate("state.miners.stone") == 5 and pg.evaluate(bkey) == "2")
    ok("late A 409 after switch: no extra GET or PUT for B", [x for x in seen if x[0] in ("PUT",)].__len__() == 1)
    pg.close()

    # 7. Malformed miningStats / miners in mining answers never contaminate local progress
    def mine_answer(version, miners=None, stats=None, drops=None):
        body = {"ok": True, "version": version,
                "miners": miners if miners is not None else {"stone": 110, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1},
                "miningStats": stats, "drops": drops if drops is not None else {"stone": 10, "copper": 0, "iron": 0, "crystal": 0}}
        return ("POST", "mine", 200, body)
    good_stats = {"actions": 1, "total": 10}
    bad_cases = [
        ("string", {"stats": "abc"}),
        ("array", {"stats": [5, 5]}),
        ("null", {"stats": None, "_null": True}),
        ("text numbers", {"stats": {"actions": "5", "total": 10}}),
        ("negative", {"stats": {"actions": -1, "total": 10}}),
        ("decimal", {"stats": {"actions": 1.5, "total": 10}}),
        ("missing total", {"stats": {"actions": 1}}),
        ("bad miners", {"stats": good_stats, "miners": {"stone": "x", "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}}),
        ("bad drops", {"stats": good_stats, "drops": {"stone": None}}),
    ]
    for name, case in bad_cases:
        pg = fresh_page()
        signed_in(pg, 5, P(level=4, stone=100, miningStats={"actions": 2, "total": 20}))
        body = mine_answer(6, miners=case.get("miners"), stats=case["stats"], drops=case.get("drops"))
        if case.get("_null"): body[3]["miningStats"] = None
        q(body, ("GET", "progress", 200, {"ok": True, "progress": P(level=4, stone=110, miningStats={"actions": 3, "total": 30}), "version": 6}))
        pg.evaluate("savoServerMine()"); pg.wait_for_timeout(500)
        stats = pg.evaluate("state.miningStats"); local = pg.evaluate(f"JSON.parse(localStorage.getItem('savoLegendsV2:wallet:{A}')).miningStats")
        ok(f"malformed mining answer ({name}): not merged; server progress re-read",
           stats == {"actions": 3, "total": 30} and local == {"actions": 3, "total": 30} and pg.evaluate("state.miners.stone") == 110 and pg.evaluate(vkey) == "6"
           and "could not be read" in pg.evaluate("document.getElementById('mineLog').textContent"))
        pg.close()
    # extra keys are dropped from a valid answer
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, stone=100))
    q(mine_answer(6, stats={"actions": 1, "total": 10, "evil": "x"}, miners={"stone": 110, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1, "evil": 1}))
    pg.evaluate("savoServerMine()"); pg.wait_for_timeout(300)
    ok("valid mining answer applied; unknown keys dropped", pg.evaluate("state.miningStats") == {"actions": 1, "total": 10}
       and "evil" not in pg.evaluate("Object.keys(state.miners)") and pg.evaluate("state.miners.stone") == 110 and pg.evaluate(vkey) == "6")
    pg.close()
    # malformed miningStats inside server progress (reconcile / applyServer) keeps the local stats
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, miningStats={"actions": 2, "total": 20}))
    q(("PUT", "progress", 409, {"ok": False, "version": 7, "progress": P(level=6, miningStats="abc")}))
    pg.evaluate("state.potions = 0; save()"); pg.wait_for_timeout(3500)
    ok("server progress with malformed miningStats: rest applied, local stats kept", pg.evaluate("state.level") == 6 and pg.evaluate("state.miningStats") == {"actions": 2, "total": 20})
    pg.close()

    # 8. Mining/action answers with an invalid or stale version
    for name, bad in [("string", "6"), ("null", None), ("decimal", 6.5), ("negative", -6), ("missing", "__missing__")]:
        pg = fresh_page()
        signed_in(pg, 5, P(level=4, stone=100, miningStats={"actions": 2, "total": 20}))
        ans = mine_answer(6, stats={"actions": 3, "total": 30}, miners={"stone": 999, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1})
        if bad == "__missing__": del ans[3]["version"]
        else: ans[3]["version"] = bad
        q(ans, ("GET", "progress", 200, {"ok": True, "progress": P(level=4, stone=110, miningStats={"actions": 3, "total": 30}), "version": 6}))
        pg.evaluate("savoServerMine()"); pg.wait_for_timeout(500)
        ok(f"mining answer with {name} version: not applied; progress re-read from server",
           pg.evaluate("state.miners.stone") == 110 and pg.evaluate(vkey) == "6" and ("GET", "progress", None) in seen
           and pg.evaluate(f"JSON.parse(localStorage.getItem('savoLegendsV2:wallet:{A}')).miners.stone") == 110)
        pg.close()
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, stone=100))
    q(mine_answer(4, stats={"actions": 9, "total": 99}, miners={"stone": 1, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}))
    n = len(seen); pg.evaluate("savoServerMine()"); pg.wait_for_timeout(400)
    ok("mining answer with stale valid version (v4 < v5): ignored, no extra request, nothing overwritten",
       pg.evaluate("state.miners.stone") == 100 and pg.evaluate(vkey) == "5" and len(seen) == n + 1)
    pg.close()
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, wins=10))
    q(("POST", "hero/upgrade", 200, {"ok": True, "version": "6", "result": {}, "progress": P(level=1, wins=0)}),
      ("GET", "progress", 200, {"ok": True, "progress": P(level=4, wins=10, heroLevels={"Zarion": 2, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1}), "version": 6}))
    pg.evaluate("savoServer.upgradeHero('Zarion')"); pg.wait_for_timeout(500)
    ok("action answer with invalid version: not applied; progress re-read from server",
       pg.evaluate("state.level") == 4 and pg.evaluate("state.heroLevels.Zarion") == 2 and pg.evaluate(vkey) == "6")
    pg.close()

    # 9. Recovery after malformed miningStats in server progress
    pg = fresh_page()
    signed_in(pg, 5, P(level=4, stone=100, miningStats={"actions": 2, "total": 20}))
    q(("PUT", "progress", 409, {"ok": False, "version": 7, "progress": P(level=6, stone=100, miningStats={"actions": "x", "total": -1})}))
    pg.evaluate("state.potions = 0; save()"); pg.wait_for_timeout(3500)
    ok("malformed server miningStats: local stats stay valid", pg.evaluate("state.miningStats") == {"actions": 2, "total": 20} and pg.evaluate(vkey) == "7")
    q(mine_answer(8, stats={"actions": 5, "total": 55}, miners={"stone": 110, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}))
    pg.evaluate("savoServerMine()"); pg.wait_for_timeout(400)
    ok("malformed server miningStats: next valid server answer recovers the stats", pg.evaluate("state.miningStats") == {"actions": 5, "total": 55} and pg.evaluate(vkey) == "8")
    q(("PUT", "progress", 200, {"ok": True, "version": 9}))
    pg.evaluate("state.relics = 0; save()"); pg.wait_for_timeout(3500)
    ok("malformed server miningStats: sync keeps working (upload with baseVersion 8)", ("PUT", "progress", 8) in seen and pg.evaluate(vkey) == "9")
    pg.close()
    b.close()
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
