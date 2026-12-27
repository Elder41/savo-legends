import json, sys, os, base64
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
SHOP = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"
HASH = "cd" * 32
def P(**m):
    base = {"stone": 0, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 2}; base.update(m)
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": base, "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(stone=10), "open": False, "pending": 1, "calls": []}
ORDER = {"id": "aaaaaaaaaaaaaaaaaaaaaaaa", "product": "pickaxes_100", "memo": "SAVO:aaaaaaaaaaaaaaaaaaaaaaaa", "receiver": SHOP, "units": 1100000000, "klv": "1100", "expiresAt": 0, "secondsLeft": 600, "status": "pending"}
SDK_STUB = """
export const web = {
  initialize: async () => {}, setProvider: () => {},
  getWalletAddress: () => window.__kw.address,
  buildTransaction: async (contracts, data) => { window.__kw.built.push({contracts, data}); if (window.__kw.memoFails && data) throw new Error('memo not supported'); return {raw: 1}; },
  signTransaction: async tx => ({...tx, sig: 1}),
  broadcastTransactions: async txs => ({ data: { txsHashes: ['""" + HASH + """'] }, error: '', code: 'successful' })
};"""
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "sdk.kleverscan.org" in u: return route.fulfill(status=200, content_type="application/javascript", body=SDK_STUB)
    if "workers.dev/api/shop/products" in u:
        price = (lambda x: x if srv["open"] else None)
        return J(route, 200, {"ok": True, "enabled": srv["open"], "mining": {"bonusMax": 4, "dailyCap": 1000, "formula": "x"},
          "products": [{"id": "pickaxes_10", "name": "10 pickaxes", "pickaxes": 10, "price_klv": price("125"), "available": srv["open"]},
                       {"id": "pickaxes_100", "name": "100 pickaxes", "pickaxes": 100, "price_klv": price("1100"), "available": srv["open"]},
                       {"id": "pickaxes_1000", "name": "1,000 pickaxes", "pickaxes": 1000, "price_klv": price("11000"), "available": srv["open"]}]})
    if "workers.dev/api/player/shop/" in u:
        action = u.rsplit("/", 1)[1]; body = json.loads(req.post_data); srv["calls"].append((action, req.headers.get("authorization"), body))
        if action == "order": return J(route, 200, {"ok": True, "result": {"order": ORDER}})
        if action == "confirm":
            if srv["pending"] > 0:
                srv["pending"] -= 1; return J(route, 202, {"ok": False, "pending": True, "error": "Waiting for the blockchain to confirm the payment…"})
            srv["v"] += 1; srv["p"]["miners"]["pickaxeCount"] = 100
            return J(route, 200, {"ok": True, "result": {"orderId": ORDER["id"], "received": {"pickaxes": 100}, "txHash": HASH}, "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/player/mine" in u:
        srv["v"] += 1; m = srv["p"]["miners"]; m["stone"] += 6
        return J(route, 200, {"ok": True, "drops": {"stone": 6, "copper": 0, "iron": 0, "crystal": 0}, "bonus": {"multiplier": 3, "extra": {"stone": 4, "copper": 0, "iron": 0}, "todayExtra": 4, "dailyCap": 1000, "capped": False},
          "version": srv["v"], "miners": m, "miningStats": {"actions": 1, "total": 6}})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev/api/market" in u: return J(route, 200, {"ok": True, "offers": [], "enabled": True, "feePercent": 3, "minPriceKlv": "10"})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": []})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    dialogs = []; pg.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    # An old local save from before Phase 2 (no pickaxeCount) must still load.
    pg.add_init_script("localStorage.clear(); localStorage.setItem('savoLegendsV2', JSON.stringify({inventoryVersion:2, miners:{stone:3,copper:0,iron:0,crystal:0,pickaxe:2}})); window.__kw = {address: '%s', built: [], memoFails: false};" % A)
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(700)
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    ok("old save loads: pickaxe level kept, count 0", pg.evaluate("state.miners.pickaxe") == 2 and pg.evaluate("state.miners.pickaxeCount") == 0)
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(400)
    ok("closed shop: 3 packs, no prices, buttons disabled", "10 pickaxes" in T("shopBoard") and "1,000 pickaxes" in T("shopBoard") and "Price coming soon" in T("shopBoard") and pg.evaluate("[...document.querySelectorAll('#shopBoard button')].every(b=>b.disabled)") and T("shopState") == "Closed")
    ok("bonus explained with limits", "up to ×4" in T("shopBonusInfo") and "1000 per day" in T("shopBonusInfo"))
    srv["open"] = True
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(400)
    pg.evaluate("[...document.querySelectorAll('#shopBoard button')][1].click()"); pg.wait_for_timeout(300)
    ok("signed out: no order", "Sign in" in T("shopStatus") and not srv["calls"])
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(400)
    ok("server progress without pickaxeCount shows 0", pg.evaluate("state.miners.pickaxeCount") == 0 and T("invPickaxeCount") == "0")
    # Klever Wallet cannot add the memo: the payment must NOT be sent without it.
    pg.evaluate("window.__kw.memoFails = true")
    pg.evaluate("[...document.querySelectorAll('#shopBoard button')][1].click()"); pg.wait_for_timeout(700)
    built = pg.evaluate("window.__kw.built")
    ok("memo required: no fallback payment without the reference", len(built) == 1 and built[0]["data"] and "order reference" in T("shopStatus") and not any(c[0] == "confirm" for c in srv["calls"]))
    pg.evaluate("window.__kw.memoFails = false; window.__kw.built = []")
    pg.evaluate("[...document.querySelectorAll('#shopBoard button')][1].click()"); pg.wait_for_timeout(4500)
    built = pg.evaluate("window.__kw.built")
    ok("order sent with token and product", [c for c in srv["calls"] if c[0] == "order"][-1][1:] == ("Bearer TOKEN-A", {"product": "pickaxes_100"}))
    ok("dialog shows price, shop wallet and reference", dialogs and "for 1100 KLV" in dialogs[-1] and "klv1lt…tfxr" in dialogs[-1] and ORDER["memo"] in dialogs[-1])
    ok("ONE KLV transfer to the shop wallet with the order memo", len(built) == 1 and built[0]["contracts"] == [{"type": 0, "payload": {"receiver": SHOP, "amount": 1100000000, "kda": "KLV"}}] and built[0]["data"] == [base64.b64encode(ORDER["memo"].encode()).decode()])
    conf = [c for c in srv["calls"] if c[0] == "confirm"]
    ok("confirm polled until delivered", len(conf) == 2 and conf[-1][2] == {"orderId": ORDER["id"], "txHash": HASH})
    ok("pickaxes shown in shop, inventory and mine", "+100 pickaxes" in T("shopStatus") and T("invPickaxeCount") == "100" and "bonus ×3.00" in T("pickaxeBonus"))
    ok("pending cleared", pg.evaluate(f"localStorage.getItem('savoShopPending:{A}')") is None)
    pg.click('[data-tab="miners"]'); pg.click("#mineDetails > summary"); pg.click("#mineButton"); pg.wait_for_timeout(600)
    ok("mining shows the bonus and today's extra", "Pickaxe bonus ×3: +4 extra" in T("mineLog") and "extra today 4 / 1000" in T("pickaxeBonus") and pg.evaluate("state.miners.pickaxe") == 2)
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
