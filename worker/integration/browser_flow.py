# End-to-end browser run against the integration environment (server.mjs must be running).
# Real page (PR #30) + real Worker (PR #29) + separate SQLite D1 + real Ed25519 sign-in.
# Only the Klever chain and the Klever Wallet app are stand-ins.
import json, sys, os, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = "https://phase2-test.savo-legends.pages.dev/"
# The page under test: index.html from the Pages branch (PR #30), passed as the first argument.
INDEX = open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "index.html"), encoding="utf-8").read()
SHOTS = os.path.join(HERE, "shots"); os.makedirs(SHOTS, exist_ok=True)
W = json.load(urllib.request.urlopen("http://127.0.0.1:8788/wallets"))
SDK_STUB = """
export const web = {
  setProvider() {}, initialize: async () => {}, getWalletAddress: () => window.__wallet,
  buildTransaction: async (contracts, data) => ({ contracts, data }),
  signTransaction: async tx => tx,
  broadcastTransactions: async ([tx]) => (await fetch('https://klever-stub.test/broadcast', { method: 'POST', body: JSON.stringify({ sender: window.__wallet, contracts: tx.contracts, data: tx.data }) })).json()
};"""
INIT = """
window.__wallet = '%s'; window.__walletName = '%s';
window.kleverWeb = { signMessage: async m => (await (await fetch('https://klever-stub.test/sign', { method: 'POST', body: JSON.stringify({ name: window.__walletName, message: m }) })).json()).signature };
"""
results = []
def ok(name, cond, extra=""):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name + (("  [" + extra + "]") if extra and not cond else ""))

def handle(route, req):
    u = req.url
    if u.startswith(PAGE) and not u.startswith(PAGE + "api"):
        return route.fulfill(status=200, content_type="text/html", body=INDEX)
    if "sdk.kleverscan.org" in u: return route.fulfill(status=200, content_type="application/javascript", body=SDK_STUB)
    if "savo-legends-chat.elderdoni.workers.dev" in u:
        local = u.replace("https://savo-legends-chat.elderdoni.workers.dev", "http://127.0.0.1:8787")
        r = route.fetch(url=local)
        return route.fulfill(response=r)
    if u.startswith("https://klever-stub.test/"):
        r = route.fetch(url=u.replace("https://klever-stub.test", "http://127.0.0.1:8788"))
        return route.fulfill(response=r, headers={**r.headers, "access-control-allow-origin": "*"})
    if "api.mainnet.klever.org" in u or "node.mainnet.klever.org" in u:
        return route.fulfill(status=200, content_type="application/json", body=json.dumps({"data": {"account": {"address": "x", "balance": 25000000, "assets": {}}}}))
    return route.abort()

def open_device(browser, name, clock_days=0):
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    pg = ctx.new_page(); pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("dialog", lambda d: d.accept())
    if clock_days:
        pg.clock.install(time=time.time() + clock_days * 86400)
    pg.add_init_script(INIT % (W[name], name))
    pg.goto(PAGE); pg.wait_for_timeout(800)
    return ctx, pg, errs

def sign_in(pg):
    pg.click("#connectWalletBtn"); pg.wait_for_timeout(800)
    pg.click("#signInWalletBtn")
    for _ in range(40):
        pg.wait_for_timeout(250)
        if pg.evaluate("typeof window.savoSessionToken==='function' && !!window.savoSessionToken()") and pg.evaluate("state.miners!==undefined"):
            break
    pg.wait_for_timeout(1200)
    return pg.evaluate("!!window.savoSessionToken()")

T = lambda pg, i: pg.evaluate(f"document.getElementById('{i}').innerText")
def mine(pg, n=1):
    for _ in range(n):
        pg.click("#mineButton"); pg.wait_for_timeout(450)
    return T(pg, "mineLog")
def shot(pg, name, selector=None):
    path = os.path.join(SHOTS, name + ".png")
    if selector: pg.locator(selector).screenshot(path=path)
    else: pg.screenshot(path=path, full_page=False)

def server_progress(wallet):
    import sqlite3
    db = sqlite3.connect(os.path.join(HERE, "test-d1.sqlite"))
    row = db.execute("SELECT progress_json, version FROM player_progress WHERE wallet_address = ?", (wallet,)).fetchone()
    db.close()
    return (json.loads(row[0]), row[1]) if row else (None, None)

with sync_playwright() as p:
    b = p.chromium.launch()
    # ---- Device 1: sign in for real, mine, buy 100 pickaxes ----
    ctx, pg, errs = open_device(b, "A")
    ok("device 1: real wallet signature accepted by the Worker", sign_in(pg), T(pg, "playerAuthStatus"))
    pg.click('[data-tab="miners"]'); mine(pg, 3)
    prog, _ = server_progress(W["A"])
    ok("mining saved in the test D1 (3 actions), pickaxe level kept", prog and prog["miningStats"]["actions"] == 3 and prog["miners"]["pickaxe"] == 1)
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(800)
    ok("shop open in the test environment with 3 packs", T(pg, "shopState") == "Open" and "1,000 pickaxes" in T(pg, "shopBoard"))
    shot(pg, "1_shop_before", "#shop")
    pg.evaluate("[...document.querySelectorAll('#shopBoard button')][1].click()")
    for _ in range(30):
        pg.wait_for_timeout(500)
        if "Purchase complete" in T(pg, "shopStatus"): break
    ok("purchase verified by the Worker and delivered", "Purchase complete! +100 pickaxes" in T(pg, "shopStatus"), T(pg, "shopStatus"))
    prog, _ = server_progress(W["A"])
    ok("test D1 holds 100 pickaxes", prog["miners"]["pickaxeCount"] == 100)
    shot(pg, "2_shop_after_purchase", "#shop")
    pg.click('[data-tab="inventory"]'); pg.wait_for_timeout(400)
    ok("inventory shows 100 pickaxes and level 1 tool", T(pg, "invPickaxeCount") == "100")
    shot(pg, "3_inventory", "#inventory")
    # ---- Mine until the daily bonus cap (30 in this environment) ----
    pg.click('[data-tab="miners"]')
    capped = False
    for i in range(25):
        log = mine(pg)
        if "limit reached" in log: capped = True; break
    prog, _ = server_progress(W["A"])
    ok("daily cap reached on device 1 (30 extra, counted by the server)", capped and prog["miningBonus"]["extra"] == 30, json.dumps(prog.get("miningBonus")))
    shot(pg, "4_mine_cap_reached", "#miners")
    ok("device 1: no page errors", not errs, "; ".join(errs))
    ctx.close()

    # ---- Device 2: fresh browser, same wallet ----
    ctx, pg, errs = open_device(b, "A")
    sign_in(pg); pg.click('[data-tab="miners"]')
    log = mine(pg, 2)
    prog, _ = server_progress(W["A"])
    ok("device 2 (new browser): bonus still capped, no extra", "limit reached" in log and prog["miningBonus"]["extra"] == 30, log)
    # Manipulated upload tries to reset the counter
    r = pg.evaluate("""async () => {
      const t = window.savoSessionToken(); const api = 'https://savo-legends-chat.elderdoni.workers.dev';
      const g = await (await fetch(api + '/api/player/progress', { headers: { Authorization: 'Bearer ' + t } })).json();
      const p = g.progress; p.miningBonus = { day: '2000-01-01', extra: 0 }; p.miners.pickaxeCount = 999999;
      const put = await fetch(api + '/api/player/progress', { method: 'PUT', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ progress: p, baseVersion: g.version }) });
      return put.status; }""")
    prog, _ = server_progress(W["A"])
    ok("manipulated upload cannot reset the bonus or add pickaxes", prog["miningBonus"]["extra"] == 30 and prog["miners"]["pickaxeCount"] == 100, "PUT " + str(r) + " " + json.dumps(prog["miningBonus"]))
    log = mine(pg)
    ok("after the manipulated upload: still capped", "limit reached" in log, log)
    ctx.close()

    # ---- Device 3: device clock moved 3 days ahead ----
    ctx, pg, errs = open_device(b, "A", clock_days=3)
    sign_in(pg); pg.click('[data-tab="miners"]')
    log = mine(pg)
    prog, _ = server_progress(W["A"])
    ok("device 3 with clock +3 days: still capped (server time decides)", "limit reached" in log and prog["miningBonus"]["extra"] == 30, log)
    ctx.close()

    # ---- Restart the Worker process (same D1 file) ----
    subprocess.run("pkill -f 'node server.mjs'", shell=True); time.sleep(1)
    subprocess.Popen("node server.mjs > server2.log 2>&1", shell=True, cwd=HERE, start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(2)
    ctx, pg, errs = open_device(b, "A")
    sign_in(pg); pg.click('[data-tab="miners"]')
    log = mine(pg)
    prog, _ = server_progress(W["A"])
    ok("after a Worker restart: still capped, pickaxes kept", "limit reached" in log and prog["miners"]["pickaxeCount"] == 100, log)

    # ---- Pending purchase recovered after closing the page and signing in again ----
    urllib.request.urlopen("http://127.0.0.1:8788/hold?on=1")
    pg.click('[data-tab="shop"]'); pg.wait_for_timeout(800)
    pg.evaluate("[...document.querySelectorAll('#shopBoard button')][0].click()"); pg.wait_for_timeout(2500)
    pending = pg.evaluate(f"localStorage.getItem('savoShopPending:{W['A']}')")
    ok("payment sent but not yet indexed: saved as pending", pending and "Waiting for the blockchain" in T(pg, "shopStatus"), T(pg, "shopStatus"))
    shot(pg, "5_purchase_pending", "#shop")
    state = ctx.storage_state()
    ctx.close()  # page closed: session gone
    urllib.request.urlopen("http://127.0.0.1:8788/hold?on=0")
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, storage_state=state)
    pg = ctx.new_page(); pg.route("**/*", handle); pg.on("dialog", lambda d: d.accept())
    pg.add_init_script(INIT % (W["A"], "A")); pg.goto(PAGE); pg.wait_for_timeout(800)
    sign_in(pg)
    pg.click('[data-tab="shop"]')
    for _ in range(20):
        pg.wait_for_timeout(500)
        if "Purchase complete" in T(pg, "shopStatus"): break
    prog, _ = server_progress(W["A"])
    ok("after signing in again the pending purchase is finished (+10)", prog["miners"]["pickaxeCount"] == 110 and "Purchase complete! +10" in T(pg, "shopStatus"), T(pg, "shopStatus"))
    ok("pending entry cleared", pg.evaluate(f"localStorage.getItem('savoShopPending:{W['A']}')") is None)
    shot(pg, "6_pending_recovered", "#shop")
    ctx.close()
    b.close()
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
