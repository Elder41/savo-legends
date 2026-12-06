# Two extra checks for PR #18:
#  A. An old serverAction() from wallet A that ends while wallet B has an action running must
#     not release B's busy lock (B's next request must wait for B's own action).
#  B. A real HTTP answer whose headers arrive but whose JSON body stalls must be cancelled by
#     the time limit (real Chromium network stack, local HTTPS server that stops mid-body).
import json, sys, os, time, ssl, threading, subprocess, tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1])
A = "klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; B = "klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

class Stall(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.end_headers()
    def stall(self):
        self.send_response(200); self.cors()
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", "500"); self.end_headers()
        self.wfile.write(b'{"ok": true, "version": 9, '); self.wfile.flush()
        STALLED.append(self.path); time.sleep(20)  # headers + partial body, then nothing
    do_GET = do_POST = do_PUT = stall
STALLED = []
srv = ThreadingHTTPServer(("127.0.0.1", 0), Stall)
# Throw-away self-signed certificate for the local HTTPS server (needs openssl).
CERT_DIR = tempfile.mkdtemp()
subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", CERT_DIR + "/k.pem",
                "-out", CERT_DIR + "/c.pem", "-days", "1", "-subj", "/CN=localhost"], check=True, capture_output=True)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(CERT_DIR + "/c.pem", CERT_DIR + "/k.pem")
srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

script = {"queue": [], "stall": set()}; seen = []
def P(level=1, stone=0, **kw):
    d = {"level": level, "xp": 0, "wins": 0, "crystals": 0, "potions": 0, "materials": 0, "shards": 0, "relics": 0,
         "chests": {"common": 0, "rare": 0, "epic": 0, "legendary": 0},
         "heroLevels": {"Zarion": 1, "Aquaria": 1, "Terrak": 1, "Zephir": 1, "Solarius": 1, "Noctaris": 1},
         "miners": {"stone": stone, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1},
         "miningStats": {"actions": 0, "total": 0}, "battleStartedAt": 0, "marketOffers": []}
    d.update(kw); return d
def handle(route, req):
    u = req.url
    if "workers.dev/api/player/" in u:
        path = u.split("/api/player/")[1]
        if (req.method, path) in script["stall"]:
            script["stall"].discard((req.method, path))
            return route.continue_(url=f"https://127.0.0.1:{PORT}/stall/{path}")
        seen.append((time.time(), req.method, path, req.headers.get("authorization", "")[-4:]))
        for i, (m, suffix, status, body) in enumerate(script["queue"]):
            if m == req.method and path == suffix:
                script["queue"].pop(i)
                return route.fulfill(status=status, content_type="application/json", body=json.dumps(body), headers={"Access-Control-Allow-Origin": "*"})
        return route.fulfill(status=500, content_type="application/json", body=json.dumps({"ok": False}), headers={"Access-Control-Allow-Origin": "*"})
    return route.continue_() if u.startswith("file://") else route.abort()
def q(*items): script["queue"].extend(items)
results = []
def ok(name, cond):
    results.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name, flush=True)
INIT = """localStorage.clear(); window.__savoTestRequestTimeoutMs = 1500;
window.__late = {}; window.__sent = [];
const __f = window.fetch;
window.fetch = async (u, o) => {
  const method = (o && o.method) || 'GET';
  window.__sent.push([performance.now(), method, String(u).split('/api/player/')[1]]);
  const lk = Object.keys(window.__late).find(k => String(u).includes(k) && window.__late[k].method === method);
  if (lk) { const d = window.__late[lk]; delete window.__late[lk]; const r = await __f(u, o); await new Promise(res => setTimeout(res, d.ms)); return r; }
  return __f(u, o);
};"""
with sync_playwright() as p:
    b = p.chromium.launch()
    def fresh_page():
        seen.clear(); script["queue"].clear(); script["stall"].clear()
        ctx = b.new_context(ignore_https_errors=True)
        pg = ctx.new_page(); pg.route("**/*", handle); pg.on("dialog", lambda d: d.accept())
        pg.add_init_script(INIT); pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(300)
        return pg
    def sign_in(pg, w, version, progress):
        q(("GET", "progress", 200, {"ok": True, "progress": progress, "version": version}))
        return pg.evaluate(f"savoSyncProgress('{w}','{w}')")
    vk = lambda w: f"localStorage.getItem('savoProgressVersion:{w}')"
    hero_ok = lambda v, lvl: ("POST", "hero/upgrade", 200, {"ok": True, "version": v, "result": {}, "progress": P(level=lvl)})

    # A. Old action from A ends while B's action is running
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4))
    q(hero_ok(6, 4))
    pg.evaluate("window.__late['hero/upgrade'] = {method: 'POST', ms: 400}; void savoServer.upgradeHero('Zarion')"); pg.wait_for_timeout(100)
    sign_in(pg, B, 2, P(level=2))
    q(hero_ok(3, 2), ("POST", "mine", 200, {"ok": True, "version": 4, "miners": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}, "miningStats": {"actions": 1, "total": 1}, "drops": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0}}))
    pg.evaluate("window.__late['hero/upgrade'] = {method: 'POST', ms: 1200}; void savoServer.upgradeHero('Aquaria')"); pg.wait_for_timeout(500)
    # A's late answer has now arrived (t ~ 0.5 s); B's action is still pending until ~1.3 s.
    pg.evaluate("window.__mineStart = performance.now(); void savoServerMine()")
    pg.wait_for_timeout(2000)
    sent = pg.evaluate("window.__sent")
    b_action_end = pg.evaluate("window.__bActionEnd || 0")
    mine_sent = [t for t, m, path in sent if path == "mine"]
    hero_sent = [t for t, m, path in sent if path == "hero/upgrade"]
    ok("A: B's mining waited for B's own action (not released by A's late answer)",
       len(mine_sent) == 1 and len(hero_sent) == 2 and mine_sent[0] - hero_sent[1] >= 1100)
    ok("A: B's results applied; A's late answer ignored", pg.evaluate("state.level") == 2 and pg.evaluate(vk(B)) == "4" and pg.evaluate(vk(A)) == "5")
    pg.close()

    # B1. Mining answer: headers arrive, JSON body stalls
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4, stone=100))
    script["stall"].add(("POST", "mine"))
    t0 = time.time(); pg.evaluate("savoServerMine()"); took = time.time() - t0
    ok("B1: stalled mining body cancelled by the time limit", 1.3 < took < 5 and "Mining failed" in pg.evaluate("document.getElementById('mineLog').textContent"))
    ok("B1: nothing applied, mining lock released", pg.evaluate("state.miners.stone") == 100 and pg.evaluate(vk(A)) == "5")
    q(("POST", "mine", 200, {"ok": True, "version": 6, "miners": {"stone": 101, "copper": 0, "iron": 0, "crystal": 0, "pickaxe": 1}, "miningStats": {"actions": 1, "total": 1}, "drops": {"stone": 1, "copper": 0, "iron": 0, "crystal": 0}}))
    pg.evaluate("savoServerMine()")
    ok("B1: mining works again afterwards", pg.evaluate("state.miners.stone") == 101)
    pg.close()

    # B2. Action answer: headers arrive, JSON body stalls
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4))
    script["stall"].add(("POST", "hero/upgrade"))
    t0 = time.time(); pg.evaluate("savoServer.upgradeHero('Zarion')"); took = time.time() - t0
    ok("B2: stalled action body cancelled and reported as a connection problem",
       1.3 < took < 5 and "Connection problem" in pg.evaluate("document.getElementById('heroTrainingLog').textContent") and pg.evaluate(vk(A)) == "5")
    pg.close()

    # B3. Progress answer (upload): headers arrive, JSON body stalls
    pg = fresh_page()
    sign_in(pg, A, 5, P(level=4))
    script["stall"].add(("PUT", "progress"))
    pg.evaluate("state.potions = 0; save()"); pg.wait_for_timeout(3000 + 2200)
    q(("PUT", "progress", 200, {"ok": True, "version": 6}))
    pg.evaluate("state.relics = 0; save()"); pg.wait_for_timeout(3600)
    ok("B3: stalled upload body cancelled; next upload goes through", pg.evaluate(vk(A)) == "6")
    pg.close()
    ok("B: the local server really stalled mid-body for each case", len(STALLED) == 3)
    b.close()
srv.shutdown()
print(f"{sum(results)}/{len(results)} passed")
sys.exit(0 if all(results) else 1)
