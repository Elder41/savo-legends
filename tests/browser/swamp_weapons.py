"""Swamp Defense weapon shop (KLV): guests and closed shop see no prices; signed-in players buy with
Klever Wallet (one KLV transfer to the shop wallet carrying the order reference); bought weapons join
the weapon button; shop weapons are never stronger than the free rifle; the Weapons screen fits phones.
Mocked Worker and Klever SDK: no real KLV is moved.
   python3 tests/browser/swamp_weapons.py <repo folder>"""
import json, sys, os, base64
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
SHOP = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"
HASH = "ab" * 32
def P():
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
            "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 0, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}, "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
srv = {"open": False, "owned": [], "pending": 1, "calls": []}
ORDER = {"id": "bbbbbbbbbbbbbbbbbbbbbbbb", "weapon": "harpoon", "memo": "SAVO:bbbbbbbbbbbbbbbbbbbbbbbb", "receiver": SHOP, "units": 150000000, "klv": "150", "expiresAt": 0, "secondsLeft": 600, "status": "pending"}
PRICES = {"smg": "100", "harpoon": "150", "flamer": "200"}
NAMES = {"smg": "Swamp SMG", "harpoon": "Harpoon Gun", "flamer": "Flamethrower"}
SDK_STUB = """
export const web = {
  initialize: async () => {}, setProvider: () => {},
  getWalletAddress: () => window.__kw.address,
  buildTransaction: async (contracts, data) => { window.__kw.built.push({contracts, data}); return {raw: 1}; },
  signTransaction: async tx => ({...tx, sig: 1}),
  broadcastTransactions: async txs => ({ data: { txsHashes: ['""" + HASH + """'] }, error: '', code: 'successful' })
};"""
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if "sdk.kleverscan.org" in u: return route.fulfill(status=200, content_type="application/javascript", body=SDK_STUB)
    if "workers.dev/api/swamp/weapons" in u:
        auth = req.headers.get("authorization"); srv["calls"].append(("list", auth, None))
        owned = srv["owned"] if auth else []
        open_ = srv["open"] and bool(auth)
        return J(route, 200, {"ok": True, "enabled": open_, "testMode": False, "signedIn": bool(auth), "owned": owned,
          "weapons": [{"id": k, "name": NAMES[k], "owned": k in owned, "price_klv": PRICES[k] if open_ else None, "available": open_ and k not in owned} for k in ["smg", "harpoon", "flamer"]]})
    if "workers.dev/api/player/swamp-weapons/" in u:
        action = u.rsplit("/", 1)[1]; body = json.loads(req.post_data); srv["calls"].append((action, req.headers.get("authorization"), body))
        if action == "order": return J(route, 200, {"ok": True, "result": {"order": ORDER}})
        if action == "confirm":
            if srv["pending"] > 0:
                srv["pending"] -= 1; return J(route, 202, {"ok": False, "pending": True, "error": "Waiting for the blockchain to confirm the payment…"})
            srv["owned"] = sorted(set(srv["owned"]) | {"harpoon"})
            return J(route, 200, {"ok": True, "result": {"orderId": ORDER["id"], "weapon": "harpoon", "txHash": HASH}, "owned": srv["owned"]})
    if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": P(), "version": 3})
    if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": []})
    return route.continue_() if u.startswith("file://") else route.abort()
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + ("" if c else f"  [{extra}]"))
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 390, "height": 844}, has_touch=True); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    dialogs = []; pg.on("dialog", lambda d: (dialogs.append(d.message), d.accept()))
    pg.add_init_script("localStorage.clear(); window.__kw = {address: '%s', built: []};" % A)
    pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(700)
    D = lambda js: pg.evaluate("SwampDefense.debug." + js)
    sheet = lambda: pg.inner_text("#sdSheet")
    def weapons_screen():
        pg.click('#sdSheet [data-sd="weapons"]'); pg.wait_for_timeout(500)

    # ---- fairness: no shop weapon beats the free rifle
    pg.evaluate("SwampDefense.open()"); pg.wait_for_timeout(500)
    st = D("wstats()")
    ok("shop weapons are never stronger than the rifle (damage per second)", all(v["dps"] <= st["rifle"]["dps"] + 1e-9 for v in st.values() if v["shop"]) and sum(v["shop"] for v in st.values()) == 3, st)

    # ---- guest
    ok("levels screen has a Weapons button", pg.locator('#sdSheet [data-sd="weapons"]').is_visible())
    weapons_screen()
    t = sheet()
    ok("guest: 3 weapons, sign-in note, nothing for sale", all(n in t for n in NAMES.values()) and "Sign in with Klever Wallet" in t and pg.locator('#sdSheet [data-sd="wbuy"]').count() == 0, t)
    ok("guest: weapon button only cycles rifle/shotgun", D("cycle()") == ["rifle", "shotgun"] and D("owned()") == [])
    ok("guest: no order sent", not any(c[0] == "order" for c in srv["calls"]))

    # ---- signed in, shop closed
    pg.evaluate("SwampDefense.close()")
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(500)
    pg.evaluate("SwampDefense.open()"); pg.wait_for_timeout(400); weapons_screen()
    ok("signed in, shop closed: 'opens soon', no prices", "opens soon" in sheet() and pg.locator('#sdSheet [data-sd="wbuy"]').count() == 0, sheet())

    # ---- shop open: buy the Harpoon Gun
    srv["open"] = True
    pg.click('#sdSheet [data-sd="map"]'); pg.wait_for_timeout(200); weapons_screen()
    btns = pg.locator('#sdSheet [data-sd="wbuy"]')
    ok("shop open: three KLV prices", btns.count() == 3 and "100 KLV" in sheet() and "150 KLV" in sheet() and "200 KLV" in sheet(), sheet())
    pg.click('#sdSheet [data-sd="wbuy"][data-w="harpoon"]'); pg.wait_for_timeout(4800)
    built = pg.evaluate("window.__kw.built")
    orders = [c for c in srv["calls"] if c[0] == "order"]
    ok("order sent with the session and the weapon", orders and orders[-1][1:] == ("Bearer TOKEN-A", {"weapon": "harpoon"}), orders)
    ok("dialog shows weapon, price, shop wallet and reference", dialogs and "Harpoon Gun for 150 KLV" in dialogs[-1] and "klv1lt…tfxr" in dialogs[-1] and ORDER["memo"] in dialogs[-1], dialogs)
    ok("ONE KLV transfer to the shop wallet with the order memo", len(built) == 1 and built[0]["contracts"] == [{"type": 0, "payload": {"receiver": SHOP, "amount": 150000000, "kda": "KLV"}}] and built[0]["data"] == [base64.b64encode(ORDER["memo"].encode()).decode()], built)
    conf = [c for c in srv["calls"] if c[0] == "confirm"]
    ok("confirm polled until delivered", len(conf) == 2 and conf[-1][2] == {"orderId": ORDER["id"], "txHash": HASH}, conf)
    ok("weapon shown as owned, others still for sale", "Owned" in pg.inner_text('#sdSheet [data-wid="harpoon"]') and pg.locator('#sdSheet [data-sd="wbuy"]').count() == 2, sheet())
    ok("purchase message", "Purchase complete" in sheet(), sheet())
    ok("pending payment cleared", pg.evaluate(f"localStorage.getItem('savoSwampWeaponPending:{A}')") is None)
    ok("weapon button now cycles to the Harpoon Gun", D("cycle()") == ["rifle", "shotgun", "harpoon"] and D("owned()") == ["harpoon"])

    # ---- the harpoon goes through a whole line; the rifle stops at the first enemy
    def line_test(w):
        pg.click('#sdSheet [data-sd="start"]'); pg.wait_for_timeout(300)
        D("lock(true)"); D("clear()")
        D(f"weapon('{w}')")
        pg.evaluate("SwampDefense.debug.scene({enemies: [['bigcroc', 330, 331], ['bigcroc', 400, 331], ['bigcroc', 470, 331]], aimX: 330, aimY: 300})")
        before = [e["hp"] for e in D("ents()")]
        pg.evaluate("SwampDefense.debug.state()")
        D("hold(true)"); D("step(0.05)"); D("hold(false)"); D("step(1.0)")
        after = [e["hp"] for e in D("ents()")]
        hit = sum(1 for x, y in zip(before, after) if y < x)
        pg.evaluate("SwampDefense.debug.map()"); pg.wait_for_timeout(100)
        return hit
    hits_h = line_test("harpoon"); hits_r = line_test("rifle")
    ok("harpoon pierces the line (3 hit) while the rifle hits 1", hits_h == 3 and hits_r == 1, (hits_h, hits_r))
    ok("a weapon not owned cannot be selected", (D("weapon('flamer')") or True) and D("state()")["weapon"] == "rifle")

    # ---- layout: the Weapons screen fits small phones, with buttons as big as the approved Upgrades screen
    MEASURE = """() => { const s = document.querySelector('#sdSheet .sdCard'); const r = s.getBoundingClientRect();
      const bs = [...s.querySelectorAll('.sdUp button')].map(b => b.getBoundingClientRect());
      return { inside: r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1, minW: Math.min(...bs.map(q => q.width)), minH: Math.min(...bs.map(q => q.height)) }; }"""
    for w, h in ((375, 667), (320, 568), (844, 390)):
        pg.set_viewport_size({"width": w, "height": h}); pg.wait_for_timeout(200)
        pg.evaluate("SwampDefense.debug.map()"); pg.wait_for_timeout(150)
        pg.click('#sdSheet [data-sd="upgrades"]'); pg.wait_for_timeout(150); up = pg.evaluate(MEASURE)
        weapons_screen(); wp = pg.evaluate(MEASURE)
        ok(f"{w}x{h}: Weapons screen fits; buttons as big as on Upgrades", wp["inside"] and wp["minW"] >= up["minW"] - 0.5 and wp["minH"] >= up["minH"] - 0.5, (wp, up))
    ok("no page errors", not errs, errs)
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
