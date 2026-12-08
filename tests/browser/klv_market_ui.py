import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
SELLER = "klv1geut04s5n3xe8pxmkh2wv2zpd8x4j0kdj93qc8ngrm3edwj4ns7sfksw5p"
FEE = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"
HASH = "ab" * 32
def P(**m):
    base = {"stone": 0, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}; base.update(m)
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": base, "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
srv = {"v": 5, "p": P(stone=100), "confirm_pending": 1, "calls": [],
       "offers": [{"id": 3, "seller_tag": "klv1ge…sw5p", "mine": False, "give_item": "iron", "give_amount": 4, "price_klv": "20", "seller_klv": "19.4", "fee_klv": "0.6", "reserved": False, "reserved_by_me": False, "reservation": None, "created_at": "x"}]}
RES = {"id": "0123456789abcdef01234567", "offerId": 3, "memo": "SAVO:0123456789abcdef01234567", "expiresAt": 0, "secondsLeft": 600,
       "payments": [{"receiver": SELLER, "units": 19400000, "klv": "19.4", "role": "seller"}, {"receiver": FEE, "units": 600000, "klv": "0.6", "role": "fee"}]}
SDK_STUB = """
export const web = {
  initialize: async () => {}, setProvider: () => {},
  getWalletAddress: () => window.__kw.address,
  buildTransaction: async (contracts, data) => { window.__kw.built.push({contracts, data}); return {raw: 1}; },
  signTransaction: async tx => { if (window.__kw.reject) throw new Error('User rejected'); return {...tx, sig: 1}; },
  broadcastTransactions: async txs => ({ data: { txsHashes: ['""" + HASH + """'] }, error: '', code: 'successful' })
};"""
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "sdk.kleverscan.org" in u: return route.fulfill(status=200, content_type="application/javascript", body=SDK_STUB)
    if "workers.dev/api/market/klv-offers" in u:
        return J(route, 200, {"ok": True, "enabled": True, "feePercent": 3, "minPriceKlv": "1", "reservationMinutes": 10, "offers": srv["offers"]})
    if "workers.dev/api/player/klv-market/" in u:
        action = u.rsplit("/", 1)[1]; body = json.loads(req.post_data)
        srv["calls"].append((action, req.headers.get("authorization"), body))
        if action == "create":
            srv["v"] += 1; srv["p"]["miners"]["stone"] -= body["giveAmount"]
            srv["offers"].insert(0, {"id": 9, "seller_tag": "klv1x6…du7s", "mine": True, "give_item": body["giveItem"], "give_amount": body["giveAmount"], "price_klv": body["priceKlv"], "seller_klv": "x", "fee_klv": "y", "reserved": False, "reserved_by_me": False, "reservation": None, "created_at": "x"})
            return J(route, 200, {"ok": True, "result": {"offerId": 9}, "version": srv["v"], "progress": srv["p"]})
        if action == "reserve": return J(route, 200, {"ok": True, "result": {"reservation": RES}})
        if action == "confirm":
            if srv["confirm_pending"] > 0:
                srv["confirm_pending"] -= 1
                return J(route, 202, {"ok": False, "pending": True, "error": "Waiting for the blockchain to confirm the payment…"})
            srv["v"] += 1; srv["p"]["miners"]["iron"] += 4; srv["offers"] = [o for o in srv["offers"] if o["id"] != 3]
            return J(route, 200, {"ok": True, "result": {"offerId": 3, "received": {"iron": 4}, "txHash": HASH}, "version": srv["v"], "progress": srv["p"]})
        if action == "cancel":
            srv["v"] += 1; srv["p"]["miners"]["stone"] += 10; srv["offers"] = [o for o in srv["offers"] if o["id"] != 9]
            return J(route, 200, {"ok": True, "result": {"offerId": 9}, "version": srv["v"], "progress": srv["p"]})
    if "workers.dev/api/market/offers" in u: return J(route, 200, {"ok": True, "offers": []})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": srv["p"], "version": srv["v"]})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": []})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    dialogs = []
    pg.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    pg.add_init_script("localStorage.clear(); window.__kw = {address: '%s', built: [], reject: false};" % A)
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(600)
    T = lambda i: pg.evaluate(f"document.getElementById('{i}').innerText")
    pg.click('[data-tab="market"]'); pg.wait_for_timeout(400)
    ok("KLV board shows offer and price", "4 Iron for 20 KLV" in T("klvBoard") and "Seller ✓ klv1ge…sw5p" in T("klvBoard"))
    ok("price preview shows 3% split", "You receive 9.7 KLV · fee 0.3 KLV (3%)" in T("klvPricePreview"))
    pg.click("#klvCreate"); pg.wait_for_timeout(200)
    ok("signed out: nothing sent", "Sign in" in T("klvStatus") and not srv["calls"])
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(300)
    pg.fill("#klvGiveAmount", "10"); pg.fill("#klvPrice", "2.5"); pg.click("#klvCreate"); pg.wait_for_timeout(500)
    c = [x for x in srv["calls"] if x[0] == "create"]
    ok("create sent with token and price", len(c) == 1 and c[0][1] == "Bearer TOKEN-A" and c[0][2] == {"giveItem": "stone", "giveAmount": 10, "priceKlv": "2.5"})
    ok("stone held", pg.evaluate("state.miners.stone") == 90 and "Offer published" in T("klvStatus"))
    pg.fill("#klvPrice", "1.1234567"); pg.click("#klvCreate"); pg.wait_for_timeout(150)
    ok("bad price refused locally", "KLV price" in T("klvStatus") and len([x for x in srv["calls"] if x[0] == "create"]) == 1)
    # Wrong account in Klever Wallet: no transaction built
    pg.evaluate("window.__kw.address = 'klv1other'")
    pg.evaluate("[...document.querySelectorAll('#klvBoard button')].find(b=>b.textContent.startsWith('Buy')).click()"); pg.wait_for_timeout(600)
    ok("different Klever account: payment refused, nothing built", "different account" in T("klvStatus") and pg.evaluate("window.__kw.built.length") == 0)
    pg.evaluate(f"window.__kw.address = '{A}'; window.__kw.reject = true")
    pg.evaluate("[...document.querySelectorAll('#klvBoard button')].find(b=>b.textContent.startsWith('Buy')).click()"); pg.wait_for_timeout(600)
    ok("rejected in wallet: no confirm sent", "No KLV was moved" in T("klvStatus") and not any(x[0] == "confirm" for x in srv["calls"]))
    pg.evaluate("window.__kw.reject = false; window.__kw.built = []")
    pg.evaluate("[...document.querySelectorAll('#klvBoard button')].find(b=>b.textContent.startsWith('Buy')).click()"); pg.wait_for_timeout(4500)
    built = pg.evaluate("window.__kw.built")
    ok("confirmation dialog lists both payments", dialogs and "19.4 KLV → seller klv1ge…sw5p" in dialogs[-1] and "0.6 KLV → SAVO fee (3%)" in dialogs[-1] and "for 20 KLV" in dialogs[-1])
    ok("ONE transaction with two exact KLV transfers + memo", len(built) == 1 and built[0]["contracts"] == [
        {"type": 0, "payload": {"receiver": SELLER, "amount": 19400000, "kda": "KLV"}},
        {"type": 0, "payload": {"receiver": FEE, "amount": 600000, "kda": "KLV"}}] and built[0]["data"] == [__import__("base64").b64encode(RES["memo"].encode()).decode()])
    conf = [x for x in srv["calls"] if x[0] == "confirm"]
    ok("confirm polled until delivered", len(conf) == 2 and conf[-1][2] == {"reservationId": RES["id"], "txHash": HASH})
    ok("materials delivered and shown", pg.evaluate("state.miners.iron") == 4 and "Purchase complete! You received 4 Iron" in T("klvStatus"))
    ok("pending cleared", pg.evaluate(f"localStorage.getItem('savoKlvPending:{A}')") is None)
    pg.evaluate("[...document.querySelectorAll('#klvBoard button')].find(b=>b.textContent==='Cancel offer').click()"); pg.wait_for_timeout(500)
    ok("cancel returns materials", pg.evaluate("state.miners.stone") == 100 and "cancelled" in T("klvStatus"))
    # A payment saved from an earlier visit is finished when the Trade Hall opens again
    srv["offers"].append({"id": 3, "seller_tag": "klv1ge…sw5p", "mine": False, "give_item": "iron", "give_amount": 4, "price_klv": "20", "seller_klv": "19.4", "fee_klv": "0.6", "reserved": True, "reserved_by_me": True, "reservation": None, "created_at": "x"})
    pg.evaluate(f"localStorage.setItem('savoKlvPending:{A}', JSON.stringify([{{reservationId:'{RES['id']}',txHash:'{HASH}',offerId:3}}]))")
    n0 = len([x for x in srv["calls"] if x[0] == "confirm"])
    pg.click("#klvRefresh"); pg.wait_for_timeout(800)
    ok("earlier pending payment resumed", len([x for x in srv["calls"] if x[0] == "confirm"]) == n0 + 1 and pg.evaluate("state.miners.iron") == 8)
    ok("no page errors", not errs)
    if errs: print(errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
