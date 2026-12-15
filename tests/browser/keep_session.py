"""SAVO LEGENDS: keep the wallet session after a page reload (owner approval 2026-12-15, test branch only).
Android's Klever Wallet browser reloads the page when the phone is rotated, and coming back from the fighting
game also reloads it. Before this fix every reload signed the player out. Now the session pass of the game
server (never a recovery phrase or a private key) is kept on the device until it expires (6 hours), and on
load the page reconnects the SAME Klever Wallet account without asking for a new signature.
Klever Wallet, the Klever API and the game server are mocked here; nothing is signed or sent for real.
   python3 tests/browser/keep_session.py <repo folder> [screenshot folder]"""
import sys, os, json, time, base64
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
URL = "file://" + REPO + "/index.html"
A = "klv1egf0ls9utkgxxn2avnuvq5nzau5jzdd483340eaq3zkjgxvdjrvqxvc4zg"
B = "klv1x6aavh0ckgedmd8k99vaqnw0mtj788c25hrncrgp6fytpn9vjssszqdu7s"
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
def b64u(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
def jwt(sub, exp_in):
    now = int(time.time())
    return ".".join([b64u(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()),
                     b64u(json.dumps({"iss": "savo", "aud": "savo", "sub": sub, "iat": now, "exp": now + exp_in}).encode()), b64u(b"x" * 32)])

SDK = """export const web = {
  setProvider() {},
  async initialize() { localStorage.setItem('testInit', String(+(localStorage.getItem('testInit') || 0) + 1));
    if (localStorage.getItem('testNoWallet')) throw new Error('Klever Wallet not found'); },
  getWalletAddress() { return localStorage.getItem('testAddr'); },
  async buildTransaction() { throw new Error('not in this test'); }, async signTransaction() { throw new Error('not in this test'); },
  async broadcastTransactions() { throw new Error('not in this test'); }
};"""
KLEVER = """window.kleverWeb = { async signMessage(m) { localStorage.setItem('testSigns', String(+(localStorage.getItem('testSigns') || 0) + 1)); return 'ab'.repeat(64); } };"""
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS"}
S = {"profile": 200, "log": []}
def J(route, status, obj): return route.fulfill(status=status, content_type="application/json", headers=CORS, body=json.dumps(obj))
def handle(route, req):
    u = req.url
    if u.startswith("file://"): return route.continue_()
    if "sdk.kleverscan.org" in u: return route.fulfill(status=200, content_type="text/javascript", headers=CORS, body=SDK)
    if req.method == "OPTIONS": return route.fulfill(status=204, headers=CORS, body="")
    if "workers.dev/api/" in u:
        path = u.split("workers.dev")[1].split("?")[0]
        S["log"].append((req.method, path, req.headers.get("authorization", "")))
        if path == "/api/auth/challenge":
            S["wallet"] = json.loads(req.post_data)["walletAddress"]
            return J(route, 200, {"ok": True, "nonce": "n1", "message": "SAVO LEGENDS sign-in n1"})
        if path == "/api/auth/verify":
            return J(route, 200, {"ok": True, "token": jwt(S["wallet"], 6 * 3600), "expiresIn": 21600})
        if path == "/api/player/profile":
            if S["profile"] != 200: return J(route, S["profile"], {"ok": False, "error": "Session expired."})
            return J(route, 200, {"ok": True, "profile": {"level": 1, "xp": 0, "wins": 0}, "inventory": {}})
        if path == "/api/player/progress":
            return J(route, 200, {"ok": True, "progress": None, "version": 0} if req.method == "GET" else {"ok": True, "version": 1})
        return J(route, 200, {"ok": True, "messages": [], "tournaments": [], "offers": []})
    if "api.mainnet.klever.org" in u: return J(route, 200, {"data": {"account": {"address": A, "balance": 5000000, "assets": []}}})
    return route.abort()

UI = """() => ({ status: document.getElementById('walletStatus').textContent, auth: document.getElementById('playerAuthStatus').textContent,
  connect: document.getElementById('connectWalletBtn').textContent, sign: document.getElementById('signInWalletBtn').textContent,
  signDisabled: document.getElementById('signInWalletBtn').disabled, connectDisabled: document.getElementById('connectWalletBtn').disabled,
  stored: localStorage.getItem('savoPlayerSession'), storedS: sessionStorage.getItem('savoPlayerSession'),
  token: window.savoSessionToken ? window.savoSessionToken() : null, active: window.savoActiveWallet ? window.savoActiveWallet() : null,
  inits: +(localStorage.getItem('testInit') || 0), signs: +(localStorage.getItem('testSigns') || 0) })"""
def wait_auth(pg, text, ms=6000):
    # Also wait until the restore or sign-in has fully finished (the Connect button is enabled again).
    try: pg.wait_for_function("t => document.getElementById('playerAuthStatus').textContent.includes(t) && !document.getElementById('connectWalletBtn').disabled", arg=text, timeout=ms); return True
    except Exception: return False
def calls(path): return [x for x in S["log"] if x[1] == path]

with sync_playwright() as p:
    b = p.chromium.launch()
    for name, w, h in [("Android portrait", 412, 915), ("iPhone", 390, 844), ("laptop", 1366, 700)]:
        S.update(profile=200, log=[])
        ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2 if SHOTS else 1)
        ctx.add_init_script(KLEVER); ctx.route("**/*", handle)
        pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto(URL); pg.wait_for_timeout(800)
        pg.evaluate(f"localStorage.setItem('testAddr', '{A}')")
        d = pg.evaluate(UI)
        ok(f"[{name}] guest: no stored session, so the page does not ask Klever Wallet for anything on load", d["inits"] == 0 and not d["stored"] and "Not connected" in d["status"], d)

        # 1. Normal connect and sign in: the pass is kept on this device.
        pg.evaluate("document.getElementById('connectWalletBtn').click()"); pg.wait_for_timeout(500)
        pg.evaluate("document.getElementById('signInWalletBtn').click()")
        ok(f"[{name}] connect + sign in works as before", wait_auth(pg, "Wallet authenticated."))
        d = pg.evaluate(UI)
        ok(f"[{name}] the session pass is kept in this device's storage (6 h pass from the server), not only for this tab",
           d["stored"] and d["stored"] == d["token"] and not d["storedS"] and d["signs"] == 1 and d["active"] == A, {k: d[k] for k in ("signs", "active")})

        # 2. Reload (Android rotation / back from the fighting game): restored without a new signature.
        S["log"] = []
        if name == "Android portrait": pg.set_viewport_size({"width": 915, "height": 412})   # the phone turned sideways
        pg.reload()
        ok(f"[{name}] after a reload the wallet is reconnected and still signed in", wait_auth(pg, "session restored"))
        pg.wait_for_timeout(300)
        d = pg.evaluate(UI)
        ok(f"[{name}] ... same wallet, same pass, no new signature, no new challenge", d["signs"] == 1 and d["active"] == A and d["token"] == d["stored"]
           and not calls("/api/auth/challenge") and not calls("/api/auth/verify") and A in d["status"] and d["connect"] == "Klever Wallet Connected"
           and d["sign"] == "Klever Wallet Authenticated" and d["signDisabled"] and not d["connectDisabled"], {k: d[k] for k in ("signs", "status", "sign")})
        prof = calls("/api/player/profile"); prog = calls("/api/player/progress")
        ok(f"[{name}] ... the profile and the progress sync use the kept pass", prof and prof[0][2] == "Bearer " + d["stored"] and prog and all(x[2] == "Bearer " + d["stored"] for x in prog), len(prog))
        if SHOTS and name == "Android portrait": pg.screenshot(path=os.path.join(SHOTS, "keep_session_restored.png"))
        if name == "Android portrait":
            pg.set_viewport_size({"width": 412, "height": 915}); S["log"] = []; pg.reload()
            ok(f"[{name}] turning the phone back (second reload) keeps it too", wait_auth(pg, "session restored") and not calls("/api/auth/verify") and pg.evaluate(UI)["signs"] == 1)

        # 3. Klever Wallet now on another account: the pass is not used and is removed.
        pg.evaluate(f"localStorage.setItem('testAddr', '{B}')"); S["log"] = []
        pg.reload(); pg.wait_for_timeout(1200)
        d = pg.evaluate(UI)
        ok(f"[{name}] another account in Klever Wallet: not signed in, pass removed, nothing sent with it", not d["stored"] and not d["token"] and d["active"] is None
           and not calls("/api/player/profile") and "different account" in d["auth"] and d["connect"] == "Connect Klever Wallet" and not d["connectDisabled"], d["auth"])

        # 4. Expired pass: removed without asking Klever Wallet.
        pg.evaluate(f"localStorage.setItem('testAddr', '{A}'); localStorage.setItem('testInit', '0'); localStorage.setItem('savoPlayerSession', '{jwt(A, -10)}')")
        pg.reload(); pg.wait_for_timeout(800)
        d = pg.evaluate(UI)
        ok(f"[{name}] expired pass: removed, Klever Wallet not asked, player shown as not connected", not d["stored"] and d["inits"] == 0 and not d["token"] and "Not connected" in d["status"], d["status"])

        # 5. Damaged pass and a pass for a bad address: removed.
        for bad in ["not-a-token", jwt("klv1short", 3600), "a.b.c"]:
            pg.evaluate("t => { localStorage.setItem('savoPlayerSession', t); localStorage.setItem('testInit', '0'); }", bad); pg.reload(); pg.wait_for_timeout(500)
            d = pg.evaluate(UI)
            ok(f"[{name}] damaged pass {bad[:12]!r}: removed, Klever Wallet not asked", not d["stored"] and d["inits"] == 0 and not d["token"])

        # 6. The server no longer accepts the pass (401): wallet stays connected, sign in is offered again.
        pg.evaluate(f"localStorage.setItem('savoPlayerSession', '{jwt(A, 3600)}')"); S.update(profile=401, log=[])
        pg.reload()
        ok(f"[{name}] pass refused by the server: asks to sign in again", wait_auth(pg, "Sign in again"))
        d = pg.evaluate(UI)
        ok(f"[{name}] ... pass removed, guest progress back, wallet still connected, Sign in button enabled", not d["stored"] and not d["token"] and d["active"] is None
           and A in d["status"] and not d["signDisabled"] and d["sign"] == "Sign in with Klever Wallet", d["auth"])
        S["profile"] = 200

        # 7. Klever Wallet not available (normal browser): pass removed, normal Connect button.
        pg.evaluate(f"localStorage.setItem('savoPlayerSession', '{jwt(A, 3600)}'); localStorage.setItem('testNoWallet', '1')")
        pg.reload(); pg.wait_for_timeout(1200)
        d = pg.evaluate(UI)
        ok(f"[{name}] Klever Wallet missing: pass removed, normal Connect button", not d["stored"] and not d["token"] and d["connect"] == "Connect Klever Wallet" and not d["connectDisabled"], d["connect"])
        pg.evaluate("localStorage.removeItem('testNoWallet')")

        # 8. Old pass kept only for the tab (before this fix) is still restored once, then moved.
        pg.evaluate(f"sessionStorage.setItem('savoPlayerSession', '{jwt(A, 3600)}')"); pg.reload()
        ok(f"[{name}] a pass from before this update (tab only) is restored too", wait_auth(pg, "session restored"))
        d = pg.evaluate(UI); ok(f"[{name}] ... and moved to the device storage", d["stored"] and not d["storedS"])

        # 9. Connecting a different wallet after a restore signs out and removes the pass.
        pg.evaluate(f"localStorage.setItem('testAddr', '{B}')")
        pg.evaluate("document.getElementById('connectWalletBtn').click()"); pg.wait_for_timeout(800)
        d = pg.evaluate(UI)
        ok(f"[{name}] switching to another wallet: signed out, pass removed", not d["stored"] and not d["token"] and d["active"] is None and "Wallet changed" in d["auth"], d["auth"])
        pg.reload(); pg.wait_for_timeout(800)
        d = pg.evaluate(UI)
        ok(f"[{name}] ... and the next reload stays signed out", not d["token"] and d["active"] is None and "Not connected" in d["status"])

        # 10. A failed connection also removes it (unchanged rule: a failed connection ends the session).
        pg.evaluate(f"localStorage.setItem('testAddr', '{A}'); localStorage.setItem('savoPlayerSession', '{jwt(A, 3600)}')"); pg.reload()
        wait_auth(pg, "session restored")
        pg.evaluate("localStorage.setItem('testNoWallet', '1'); document.getElementById('connectWalletBtn').click()"); pg.wait_for_timeout(800)
        d = pg.evaluate(UI)
        ok(f"[{name}] failed connection: signed out and pass removed", not d["stored"] and not d["token"] and d["active"] is None, d["auth"])

        ok(f"[{name}] no page errors", not errs, errs[:3])
        ctx.close()
    b.close()
print(f"\n{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
