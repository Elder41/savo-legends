"""SAVO MINERS finds showcase: every material the (mocked) server confirms for a dig appears big in
the middle, one after another, rarest first, with its real amount. Nothing is shown for a dig with
no confirmed finds, an error, a rate limit or a lost connection, and the inventory always equals
what the server sent.
   python3 tests/browser/mine_finds.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
def P():
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 5, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 10, "copper": 2, "iron": 0, "crystal": 5, "pickaxe": 4, "pickaxeCount": 0, "purple": 1, "gold": 0, "gem": 0},
            "miningStats": {"actions": 3, "total": 17}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(), "mode": "ok", "next": None, "mines": 0}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/mine" in u:
        srv["mines"] += 1; mode = srv["mode"]
        if mode == "offline": return route.abort("internetdisconnected")
        if mode == "error": return J(route, 500, {"ok": False, "error": "Server error."})
        if mode == "limit": return J(route, 429, {"ok": False, "limitReached": True, "error": "Daily mining limit reached."})
        drops, special = srv["next"]
        srv["v"] += 1; m = srv["p"]["miners"]
        for k, v in drops.items(): m[k] += v
        for k, v in (special or {}).items(): m[k] += v
        return J(route, 200, {"ok": True, "drops": drops, "special": special,
            "bonus": {"multiplier": 1, "extra": {"stone": 0, "copper": 0, "iron": 0}, "todayExtra": 0, "dailyCap": 1000, "capped": False},
            "version": srv["v"], "miners": m, "miningStats": srv["p"]["miningStats"]})
    if "workers.dev/api/player/mining/cycle" in u: return J(route, 200, {"ok": True, "enabled": False})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/shop/products" in u: return J(route, 200, {"ok": True, "enabled": False, "products": [], "mining": {"bonusMax": 4, "dailyCap": 1000}})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": []})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
with sync_playwright() as p:
    b = p.chromium.launch()
    for vw, vh in ((390, 844), (844, 390)):
        ctx = b.new_context(viewport={"width": vw, "height": vh}, device_scale_factor=3 if SHOTS else 1)
        pg = ctx.new_page(); pg.route("**/*", handle)
        errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        srv.update(v=5, p=P(), mode="ok", mines=0)
        pg.add_init_script("localStorage.clear();")
        pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(800)
        pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(800)
        pg.click('[data-tab="miners"]'); pg.wait_for_timeout(600)
        L = f"[{vw}x{vh}]"
        seen = []
        pg.expose_function("__seen", lambda m, n, t: seen.append((m, n, t)))
        pg.evaluate("() => new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => n.classList && n.classList.contains('sm-find') && window.__seen(n.dataset.mat, n.dataset.n, n.innerText.replace(/\\s+/g, ' ').trim())))).observe(document.getElementById('smWorld'), { childList: true, subtree: true })")
        mine_btn = "#smMine"
        def dig(drops, special=None, wait=3500):
            seen.clear(); srv["next"] = (drops, special); pg.click(mine_btn); pg.wait_for_timeout(wait)
        # 1) many finds: each one shows, rarest first, with the server's amount
        dig({"stone": 3, "copper": 2, "iron": 1, "crystal": 1}, {"purple": 1, "gold": 1, "gem": 0})
        mats = [s[0] for s in seen]
        ok(f"{L} every confirmed material shows, rarest first", mats == ["gold", "purple", "crystal", "iron", "copper", "stone"], seen)
        ok(f"{L} each shows its real amount", [s[1] for s in seen] == ["1", "1", "1", "1", "2", "3"], seen)
        ok(f"{L} names and amounts read right", seen and seen[0][2].endswith("Gold Ore +1") and "RARE FIND!" in seen[0][2] and seen[-1][2] == "Stone +3", seen[:1] + seen[-1:])
        inv = pg.evaluate("() => (typeof minerState !== 'undefined' && minerState) || null")
        m = srv["p"]["miners"]
        ok(f"{L} inventory equals what the server sent", inv and all(inv.get(k) == m[k] for k in ("stone", "copper", "iron", "crystal", "purple", "gold", "gem")), inv)
        # 2) a rare gem gets the epic card
        dig({"stone": 1, "copper": 0, "iron": 0, "crystal": 0}, {"purple": 0, "gold": 0, "gem": 1}, wait=400)
        SHOTS and pg.locator("#smWorld").screenshot(path=os.path.join(SHOTS, f"find_gem_{vw}.png"))
        pg.wait_for_timeout(2600)
        ok(f"{L} a rare gem shows the epic card first", seen and seen[0][0] == "gem" and "EPIC FIND!" in seen[0][2], seen)
        # 3) nothing confirmed -> nothing shown (no made-up rewards)
        dig({"stone": 0, "copper": 0, "iron": 0, "crystal": 0}, {"purple": 0, "gold": 0, "gem": 0}, wait=1500)
        ok(f"{L} a dig with no finds shows no reward", seen == [], seen)
        # 4) errors, limits and lost connection show nothing and change nothing
        for mode in ("error", "limit", "offline"):
            before = json.dumps(srv["p"]["miners"]); srv["mode"] = mode
            dig({"stone": 9, "copper": 9, "iron": 9, "crystal": 9}, {"gold": 9}, wait=1500)
            ok(f"{L} {mode}: no reward shown and nothing changes", seen == [] and json.dumps(srv["p"]["miners"]) == before, seen)
        srv["mode"] = "ok"
        # 5) a new dig replaces the rest of the previous show
        srv["next"] = ({"stone": 2, "copper": 1, "iron": 1, "crystal": 1}, {"purple": 1, "gold": 1}); seen.clear(); pg.click(mine_btn); pg.wait_for_timeout(500)
        srv["next"] = ({"stone": 1, "copper": 0, "iron": 0, "crystal": 0}, None); pg.wait_for_timeout(900); seen.clear(); pg.click(mine_btn); pg.wait_for_timeout(1800)
        ok(f"{L} a new dig shows the newest finds", seen and seen[-1][0] == "stone" and seen[-1][1] == "1", seen)
        ok(f"{L} no page errors", not errs, errs)
        SHOTS and pg.locator("#smWorld").screenshot(path=os.path.join(SHOTS, f"find_last_{vw}.png"))
        ctx.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
