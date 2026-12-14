"""SAVO Fighting Legends: NFT Genesis cosmetics (owner approval 2026-12-14, test branch only).
Mocked Klever Wallet SDK and Klever API. Checks: the wallet is read without signing; owned cards give the
fighter's select card its rarity frame and tag and an aura in the fight; any Genesis NFT gives the Genesis
NFT Holder badge; COSMETIC ONLY (stats identical with and without cards); no cards / API error still play.
   python3 tests/browser/fighting_genesis.py <repo folder> [screenshot folder]"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1]); SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
A = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"
SDK = "export const web = { initialize: async () => { window.__sdkInit = (window.__sdkInit||0)+1; }, getWalletAddress: () => '%s', signMessage: async () => { window.__signed = true; }, buildTransaction: async () => { window.__tx = true; } };"
res = []
def ok(n, c): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n)
def run(b, nonces, label, api_status=200, wallet=A, shots=None):
    calls = []
    pg = b.new_page(viewport={"width": 844, "height": 390}, device_scale_factor=2 if shots else 1)
    def handle(route, req):
        u = req.url
        if u.startswith("https://sdk.kleverscan.org/"):
            return route.fulfill(status=200, content_type="application/javascript", body=SDK % wallet)
        if u.startswith("https://api.mainnet.klever.org/"):
            calls.append(u)
            if api_status != 200: return route.fulfill(status=api_status, body="{}")
            col = [{"address": wallet, "assetId": "SAVOFL-2RGS/%d" % n, "collection": "SAVOFL-2RGS", "nftNonce": n, "balance": 1} for n in nonces]
            col.append({"assetId": "OTHER-1234/9", "collection": "OTHER-1234", "nftNonce": 9, "balance": 1})   # other collections are ignored
            return route.fulfill(status=200, content_type="application/json", body=json.dumps({"data": {"collection": col}, "pagination": {"totalPages": 1}, "error": ""}))
        return route.continue_() if u.startswith("file://") else route.abort()
    pg.route("**/*", handle)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto("file://" + REPO + "/fighting.html"); pg.wait_for_timeout(1500)
    stats0 = pg.evaluate("JSON.stringify(SFL.ROSTER)")
    ok(f"[{label}] before connecting: no wallet call, plain button", not calls and pg.inner_text("#genBtn") == "🃏 Genesis NFTs")
    pg.click("#genBtn"); pg.wait_for_timeout(900)
    info = pg.evaluate("""(() => ({ tags: [...document.querySelectorAll('#cards .card')].map(c => [c.dataset.id, (c.querySelector('.gtag')||{}).textContent || '', [...c.classList].filter(k => /^g[0-3]$/.test(k)).join('')]),
        btn: document.getElementById('genBtn').textContent, hint: document.querySelector('#select .hint').textContent,
        signed: !!window.__signed, tx: !!window.__tx }))()""")
    ok(f"[{label}] no signature and no transaction asked", not info["signed"] and not info["tx"])
    stats1 = pg.evaluate("JSON.stringify(SFL.ROSTER)")
    ok(f"[{label}] cosmetic only: fighter stats identical with and without cards", stats0 == stats1)
    if shots: pg.screenshot(path=os.path.join(shots, f"genesis_select_{label}.png"))
    out = (pg, info, errs, calls)
    return out
with sync_playwright() as p:
    b = p.chromium.launch()
    # Owner-like wallet: Kenji Common(1) + Kenji Legendary(4), Marcus Rare(6), Lucía Epic(11).
    pg, info, errs, calls = run(b, [1, 4, 6, 11], "owner", shots=SHOTS)
    tags = {t[0]: (t[1], t[2]) for t in info["tags"]}
    ok("Kenji shows his best card: Legendary frame and tag", tags["K"] == ("Genesis · Legendary ★★★★", "g3"))
    ok("Marcus Rare, Lucía Epic", tags["B"] == ("Genesis · Rare ★★", "g1") and tags["J"] == ("Genesis · Epic ★★★", "g2"))
    ok("fighters without a card stay as they are", all(tags[i] == ("", "") for i in "TLR"))
    ok("Genesis NFT Holder badge", info["btn"] == "🏅 Genesis NFT Holder" and "Genesis NFT Holder!" in info["hint"] and "Cosmetic only" in info["hint"])
    ok("reads only the SAVOFL-2RGS collection of the connected wallet", calls and all(("/address/" + A + "/collection/SAVOFL-2RGS") in u for u in calls))
    ok("remembered for next time (address only)", pg.evaluate("localStorage.getItem('sflGenesisWallet')") == A)
    # Fight: Kenji first; the aura is drawn for the player only.
    pg.evaluate("SFL.startFight(['K','B','J','T','L'])"); pg.wait_for_timeout(1800)
    aura = pg.evaluate("""(() => { const a = SFL.active(0), b = SFL.active(1); const calls = []; const c = { save(){}, restore(){}, beginPath(){}, ellipse(){ calls.push(1); }, stroke(){}, fill(){} };
        SFL.genesisAura(c, a, 0); const mine = calls.length; calls.length = 0; SFL.genesisAura(c, b, 0); return [a.def.id, mine, calls.length]; })()""")
    hp_owner = pg.evaluate("JSON.stringify(SFL.G.teams[0].map(f => [f.def.id, f.maxHp, f.def.id]))")
    ok("in the fight Kenji gets the aura, the rival never does", aura[0] == "K" and aura[1] >= 1 and aura[2] == 0)
    if SHOTS: pg.wait_for_timeout(400); pg.screenshot(path=os.path.join(SHOTS, "genesis_fight_owner.png"))
    ok("[owner] no page errors", not errs)
    if errs: print(errs)
    pg.close()
    ctx_pg, info2, errs2, calls2 = run(b, [], "no cards")
    ok("wallet without cards: no badge, no frames, friendly message", info2["btn"] == "🃏 No Genesis NFTs" and all(t[1] == "" and t[2] == "" for t in info2["tags"]) and "still play everything" in info2["hint"])
    ctx_pg.evaluate("SFL.startFight(['K','B','J','T','L'])"); ctx_pg.wait_for_timeout(1200)
    ok("cosmetic only: same health in the fight with and without cards", ctx_pg.evaluate("JSON.stringify(SFL.G.teams[0].map(f => [f.def.id, f.maxHp, f.def.id]))") == hp_owner)
    ok("wallet without cards: the fight starts normally", ctx_pg.evaluate("SFL.G.mode") == "fight" and not errs2)
    ctx_pg.close()
    pg3, info3, errs3, _ = run(b, [1], "api error", api_status=503)
    ok("Klever API down: clear message, nothing unlocked, game still works", "Could not read" in info3["hint"] and info3["btn"] == "🃏 Genesis NFTs" and "Genesis NFTs" in info3["hint"] and not errs3)
    pg3.close()
    pg4, info4, errs4, calls4 = run(b, [24], "bad address", wallet="not-a-klever-address")
    ok("a bad address from the wallet is refused before any API call", not calls4 and "Could not read" in info4["hint"] and not errs4)
    pg4.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
