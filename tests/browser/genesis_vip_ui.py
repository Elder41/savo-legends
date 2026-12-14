"""SAVO Genesis VIP (Phase 1, test branch): what players and the admin see.
The SERVER decides the VIP price (read from the blockchain); the page only shows it:
- Shop: VIP holder sees the normal price struck through, the VIP price and a VIP tag; guests see normal prices.
- Swamp Defense weapons: the buy button shows the struck normal price and the VIP price.
- NFT section: the read-only Genesis admin panel appears only when the server answers for an admin wallet.
   python3 tests/browser/genesis_vip_ui.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
OWNER = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"
def P():
    return {"level": 1, "xp": 0, "wins": 0, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
            "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0}, "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
            "miners": {"stone": 0, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}, "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
CARDS = [{"nonce": n, "fighter": ["Kenji", "Marcus", "Lucía", "Mina", "Bruno", "Rayan"][(n - 1) // 4], "rarity": ["Common", "Rare", "Epic", "Legendary"][(n - 1) % 4],
          "discountPercent": [5, 6, 8, 10][(n - 1) % 4], "owners": [{"wallet": A, "quantity": 1, "treasury": False}] if n == 4 else [{"wallet": OWNER, "quantity": 1, "treasury": True}]} for n in range(1, 25)]
ADMIN = {"ok": True, "now": 1765700000, "collection": "SAVOFL-2RGS", "supply": 24, "status": {"enabled": False, "testMode": True, "tableReady": True, "lockHours": 24},
         "discounts": [{"rarity": r, "percent": p} for r, p in zip(["Common", "Rare", "Epic", "Legendary"], [5, 6, 8, 10])], "sold": 1, "available": 23, "chainError": None,
         "cards": CARDS, "totals": {"orders": 1, "delivered": 1, "discountKlv": "12.5"},
         "uses": [{"orderId": "a" * 24, "wallet": A, "card": 4, "rarity": "Legendary", "discountPercent": 10, "listKlv": "125", "paidKlv": "112.5", "source": "shop", "at": 1765700000, "status": "delivered", "txHash": "cd" * 32}]}
def run(b, vip, admin_status, shots=None):
    calls = []
    def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", body=json.dumps(obj))
    def handle(route, req):
        u = req.url
        if "workers.dev/api/shop/products" in u:
            signed = bool(req.headers.get("authorization"))
            v = vip and signed
            pr = lambda n, d: {"price_klv": d if v else n, "list_price_klv": n if v else None}
            return J(route, 200, {"ok": True, "enabled": True, "testMode": True, "vip": ({"active": True, "rarity": "Legendary", "discountPercent": 10, "card": 4} if v else ({"active": False, "reason": "no_card"} if signed else None)),
              "mining": {"bonusMax": 4, "dailyCap": 1000, "formula": "x"},
              "products": [{"id": "pickaxes_10", "name": "10 pickaxes", "pickaxes": 10, "available": True, **pr("125", "112.5")},
                           {"id": "pickaxes_100", "name": "100 pickaxes", "pickaxes": 100, "available": True, **pr("1100", "990")},
                           {"id": "pickaxes_1000", "name": "1,000 pickaxes", "pickaxes": 1000, "available": True, **pr("11000", "9900")}]})
        if "workers.dev/api/swamp/weapons" in u:
            signed = bool(req.headers.get("authorization"))
            v = vip and signed
            W = {"smg": ("Swamp SMG", "100", "90"), "harpoon": ("Harpoon Gun", "150", "135"), "flamer": ("Flamethrower", "200", "180")}
            return J(route, 200, {"ok": True, "enabled": signed, "testMode": True, "signedIn": signed, "owned": [],
              "weapons": [{"id": k, "name": n, "owned": False, "price_klv": (d if v else p) if signed else None, "list_price_klv": p if v else None, "available": signed} for k, (n, p, d) in W.items()]})
        if "workers.dev/api/admin/genesis" in u:
            calls.append(req.headers.get("authorization"))
            if admin_status != 200: return J(route, admin_status, {"ok": False, "error": "Admins only."})
            return J(route, 200, ADMIN)
        if "workers.dev/api/player/progress" in u: return J(route, 200, {"ok": True, "progress": P(), "version": 3})
        if "workers.dev" in u: return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": [], "missions": []})
        return route.continue_() if u.startswith("file://") else route.abort()
    pg = b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2 if shots else 1); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html#game"); pg.wait_for_timeout(700)
    return pg, calls, errs
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" and not c else ""))
T = lambda pg, i: pg.evaluate(f"document.getElementById('{i}').innerText")
with sync_playwright() as p:
    b = p.chromium.launch()
    # ---- VIP holder who is also an admin
    pg, calls, errs = run(b, True, 200, SHOTS)
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(400)
    ok("guest (not signed in): normal prices, no VIP", "112.5" not in T(pg, "shopBoard") and "Buy for 125 KLV" in T(pg, "shopBoard") and "VIP" not in T(pg, "shopBoard"))
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(600)
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(500)
    board = T(pg, "shopBoard")
    ok("VIP holder: VIP price on the button, normal price struck through, VIP tag", "Buy for 112.5 KLV" in board and "Buy for 990 KLV" in board and "VIP −10%" in board
       and pg.evaluate("[...document.querySelectorAll('#shopBoard s.vipWas')].map(s=>s.textContent).join('|')") == "125 KLV|1100 KLV|11000 KLV", board)
    ok("VIP holder: status line names the card and says the server checked it", "Genesis NFT Holder" in T(pg, "shopStatus") and "Legendary Genesis NFT #4" in T(pg, "shopStatus") and "blockchain" in T(pg, "shopStatus"), T(pg, "shopStatus"))
    if SHOTS: pg.evaluate("document.getElementById('shop').scrollIntoView()"); pg.wait_for_timeout(200); pg.screenshot(path=os.path.join(SHOTS, "vip_shop.png"))
    pg.evaluate("SwampDefense.open()"); pg.wait_for_timeout(400); pg.click('#sdSheet [data-sd="weapons"]'); pg.wait_for_timeout(600)
    btns = pg.evaluate("[...document.querySelectorAll('#sdSheet [data-sd=\"wbuy\"]')].map(b=>b.innerText.replace(/\\s+/g,' ').trim())")
    ok("Swamp weapons: struck normal price and VIP price on each button", btns == ["100 90 KLV", "150 135 KLV", "200 180 KLV"] and pg.locator("#sdSheet [data-sd='wbuy'] s").count() == 3, btns)
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, "vip_swamp.png"))
    pg.evaluate("SwampDefense.close()"); pg.wait_for_timeout(200)
    pg.click('[data-tab="nfts"]'); pg.wait_for_timeout(700)
    ok("admin: panel appears in the NFT section, asked with the session", not pg.evaluate("document.getElementById('genAdmin').classList.contains('hidden')") and calls and calls[-1] == "Bearer TOKEN-A")
    body = T(pg, "gaBody")
    ok("admin: sold / available / VIP orders / discount given", "1 / 24" in body and "23" in body and "1 (1 paid)" in body and "12.5 KLV" in body, body[:300])
    ok("admin: the 24 Genesis NFTs with owner (treasury shown as unsold)", pg.evaluate("document.querySelectorAll('#gaBody table')[0].rows.length") == 25 and "Treasury (unsold)" in body and "klv1x6aa…du7s" in body)
    ok("admin: latest VIP discount listed; status says test mode; read-only note", "112.5 KLV (was 125, −10%)" in body and T(pg, "gaState") == "VIP test mode" and "Read only" in body)
    if SHOTS: pg.evaluate("document.getElementById('genAdmin').scrollIntoView()"); pg.wait_for_timeout(200); pg.screenshot(path=os.path.join(SHOTS, "vip_admin.png"))
    ok("no page errors (VIP + admin)", not errs, errs)
    pg.close()
    # ---- signed-in player without a card, not an admin
    pg, calls, errs = run(b, False, 403)
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(600)
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(500)
    ok("no card: normal prices, no VIP tag", "Buy for 125 KLV" in T(pg, "shopBoard") and "VIP" not in T(pg, "shopBoard") and "Genesis NFT Holder" not in T(pg, "shopStatus"))
    pg.click('[data-tab="nfts"]'); pg.wait_for_timeout(600)
    ok("not an admin: no admin panel (server said 403)", pg.evaluate("document.getElementById('genAdmin').classList.contains('hidden')") and len(calls) >= 1)
    ok("no page errors (player)", not errs, errs)
    pg.close()
    # ---- server without the VIP admin route yet (today's production worker answers 404): players see nothing
    for st in (404, 500):
        pg, calls, errs = run(b, False, st)
        pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(600)
        pg.click('[data-tab="nfts"]'); pg.wait_for_timeout(600)
        ok(f"server answers {st}: admin panel stays hidden, no error shown to the player", pg.evaluate("document.getElementById('genAdmin').classList.contains('hidden')") and "admin panel" not in pg.inner_text("#nfts") and len(calls) >= 1 and not errs)
        pg.close()
    # ---- guest opening NFTs: the admin endpoint is not even asked
    pg, calls, errs = run(b, False, 200)
    pg.click('[data-tab="nfts"]'); pg.wait_for_timeout(500)
    ok("guest: admin panel hidden and never asked", pg.evaluate("document.getElementById('genAdmin').classList.contains('hidden')") and not calls and not errs)
    pg.close(); b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
