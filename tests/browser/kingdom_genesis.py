"""SAVO LEGENDS home: Genesis chip in the top bar (owner approval 2026-12-14, test branch only).
Guest sees "Connect"; it uses the game's own Connect Klever Wallet button (address only: no signature, no payment).
Then the chip shows "Genesis NFT Holder" with any SAVOFL-2RGS Genesis NFT (cosmetic only) and the NFTs chip shows how many cards.
   python3 tests/browser/kingdom_genesis.py <repo folder>"""
import json, sys, os
from playwright.sync_api import sync_playwright
REPO = os.path.abspath(sys.argv[1])
A = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"
SDK = "export const web = { initialize: async () => {}, setProvider: () => {}, getWalletAddress: () => '%s', signMessage: async () => { window.__signed = true; }, buildTransaction: async () => { window.__tx = true; }, signTransaction: async () => { window.__tx = true; }, broadcastTransactions: async () => { window.__tx = true; } };"
res = []
def ok(n, c, extra=""): res.append(bool(c)); print(("PASS " if c else "FAIL ") + n + (f"  [{extra}]" if extra != "" else ""))
def page(b, cards, status=200, size=(390, 844)):
    calls = []
    def h(route, req):
        u = req.url
        if u.startswith("https://sdk.kleverscan.org/"): return route.fulfill(status=200, content_type="application/javascript", body=SDK % A)
        if "api.mainnet.klever.org" in u and "/collection/SAVOFL-2RGS" in u:
            calls.append(u)
            if status != 200: return route.fulfill(status=status, body="{}")
            col = [{"collection": "SAVOFL-2RGS", "assetId": "SAVOFL-2RGS/%d" % n, "nftNonce": n, "balance": 1} for n in cards]
            col.append({"collection": "OTHER-1234", "nftNonce": 3, "balance": 5})
            return route.fulfill(status=200, content_type="application/json", body=json.dumps({"data": {"collection": col}, "pagination": {"totalPages": 1}}))
        if "api.mainnet.klever.org" in u: return route.fulfill(status=200, content_type="application/json", body='{"data":{"account":{"balance":0,"assets":{}}}}')
        if "workers.dev" in u: return route.fulfill(status=200, content_type="application/json", body='{"ok":true,"messages":[],"missions":[]}')
        return route.continue_() if u.startswith("file://") else route.abort()
    pg = b.new_page(viewport={"width": size[0], "height": size[1]}); pg.route("**/*", h)
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();")
    pg.goto("file://" + REPO + "/index.html"); pg.wait_for_timeout(900)
    return pg, calls, errs
T = lambda pg, i: pg.evaluate(f"document.getElementById('{i}').textContent")
FIT = """() => { const top = [...document.querySelectorAll('.kgTop > *:not(.kgSp):not(.kgBr)')].filter(e => e.offsetParent).map(e => [e.id || e.className, e.getBoundingClientRect()]);
  const bad = []; for (let i = 0; i < top.length; i++) { const a = top[i][1]; if (a.left < 0 || a.right > innerWidth) bad.push('out ' + top[i][0]);
    for (let j = i + 1; j < top.length; j++) { const c = top[j][1]; if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) bad.push(top[i][0] + ' x ' + top[j][0]); } }
  const g = document.getElementById('kgGen'); if (g.offsetParent && g.scrollWidth > g.clientWidth + 1) bad.push('kgGen text cut');
  const logo = document.querySelector('.kgLogo').getBoundingClientRect(); for (const [id, r] of top) if (r.bottom > logo.top + 1 && r.top < logo.bottom && r.left < logo.right && r.right > logo.left) bad.push(id + ' x logo');
  return bad; }"""
with sync_playwright() as p:
    b = p.chromium.launch()
    pg, calls, errs = page(b, list(range(1, 25)))
    ok("guest: chip says Connect, NFTs says View, nothing read yet", T(pg, "kgGenVal") == "Connect" and T(pg, "kgGenLbl") == "WALLET" and T(pg, "kgNftVal") == "View" and not calls)
    pg.click("#kgGen"); pg.wait_for_timeout(1500)
    ok("Connect uses the game's own Connect Klever Wallet (wallet status updated)", ("Wallet connected: " + A) in T(pg, "walletStatus"), T(pg, "walletStatus"))
    ok("24 Genesis NFTs: chip shows Genesis NFT Holder", T(pg, "kgGenLbl") == "GENESIS NFT" and T(pg, "kgGenVal") == "Holder" and pg.evaluate("document.getElementById('kgGen').classList.contains('founder')"))
    ok("NFTs chip counts only SAVOFL-2RGS cards", T(pg, "kgNftVal") == "24")
    ok("no signature and no transaction", not pg.evaluate("!!(window.__signed || window.__tx)"))
    ok("reads only the SAVOFL-2RGS collection of that wallet", calls and all(("/address/" + A + "/collection/SAVOFL-2RGS") in u for u in calls))
    ok("Fighting Legends gets the same public address", pg.evaluate("localStorage.getItem('sflGenesisWallet')") == A)
    ok("still the kingdom screen after connecting", pg.evaluate("!document.getElementById('kg').classList.contains('hidden')"))
    pg.click("#kgGen"); pg.wait_for_timeout(300)
    ok("Founder chip opens the NFT section", pg.evaluate("!!document.getElementById('nfts') && !document.getElementById('nfts').classList.contains('hidden')"))
    pg.wait_for_timeout(300)
    for i in (8, 16, 23): pg.evaluate(f"document.querySelectorAll('#genGrid .genCard')[{i}].scrollIntoView()"); pg.wait_for_timeout(300)
    g = pg.evaluate("""(() => { const c = [...document.querySelectorAll('#genGrid .genCard')];
      return { n: c.length, mine: c.filter(x => x.classList.contains('mine')).length, imgs: c.filter(x => x.querySelector('img').complete && x.querySelector('img').naturalWidth > 0).length,
        first: c[0] && c[0].innerText.replace(/\\s+/g, ' '), last: c[23] && c[23].innerText.replace(/\\s+/g, ' '), status: document.getElementById('genStatus').textContent,
        connectHidden: document.getElementById('genConnect').classList.contains('hidden'), old: /collection concepts only|Hero NFTs|Pet NFTs/.test(document.getElementById('nfts').innerText),
        cosmetic: /Cosmetic only/.test(document.getElementById('nfts').innerText), xport: [...document.querySelectorAll('#nfts a')].map(a => [a.href, a.target, a.rel].join(' ')),
        footer: document.querySelector('.footer').textContent }; })()""")
    ok("NFT section: the 24 real Genesis cards with their pictures", g["n"] == 24 and g["imgs"] == 24, g)
    ok("NFT section: card 1 is Kenji Common, card 24 is Rayan Legendary", g["first"].startswith("Kenji #01") and "COMMON" in g["first"] and g["last"].startswith("Rayan #24") and "LEGENDARY" in g["last"], (g["first"], g["last"]))
    ok("NFT section: all 24 marked as yours, Founder status", g["mine"] == 24 and "Genesis NFT Holder" in g["status"] and "you own 24 of the 24 Genesis NFTs" in g["status"] and g["connectHidden"], g["status"])
    ok("NFT section: old concept cards gone, cosmetic-only note, XPort link opens safely outside", not g["old"] and g["cosmetic"] and g["xport"] == ["https://hub.xport.app/collections/SAVOFL-2RGS _blank noopener noreferrer"], g["xport"])
    ok("footer no longer says NFTs coming soon", "coming soon" not in g["footer"] and "SAVOFL-2RGS" in g["footer"])
    pg.go_back(); pg.wait_for_timeout(300)
    ROW = "(() => { const v = ['kgSavo','kgKlv','kgNft','kgGen'].map(i => document.getElementById(i)).filter(e => e.offsetParent); return v.every(e => Math.abs(e.offsetTop - v[0].offsetTop) <= 2); })()"
    for bal in [("626,640.12 SAVO", "9,714.55 KLV"), ("3,069,081.119 SAVO", "13,340.158 KLV"), ("999,999.99 SAVO", "9,999.99 KLV")]:
        pg.evaluate(f"document.getElementById('savoBalance').textContent='{bal[0]}'; document.getElementById('klvBalance').textContent='{bal[1]}'"); pg.wait_for_timeout(150)
        for (w, h) in [(320, 568), (360, 640), (375, 667), (390, 844), (430, 932)]:
            pg.set_viewport_size({"width": w, "height": h}); pg.wait_for_timeout(150)
            ok(f"{bal[1]} at {w}px: SAVO, KLV, NFTs and Genesis stay on one line", pg.evaluate(ROW) and not pg.evaluate(FIT), pg.evaluate(FIT))
    for (w, h) in [(320, 568), (360, 640), (375, 667), (390, 844), (430, 932), (768, 1024), (1280, 720), (1366, 768), (1440, 900), (1920, 1080)]:
        pg.set_viewport_size({"width": w, "height": h}); pg.wait_for_timeout(200)
        bad = pg.evaluate(FIT); ok(f"{w}x{h}: top bar fits with Founder (no overlap, nothing cut)", not bad, bad)
    ok("no page errors", not errs, errs)
    pg.close()
    pg, calls, errs = page(b, [])
    pg.evaluate(f"savoSyncProgress('TOKEN-A','{A}')"); pg.wait_for_timeout(900)
    ok("wallet without cards (signed in): chip says Linked, NFTs says View, game unchanged", T(pg, "kgGenVal") == "Linked" and T(pg, "kgNftVal") == "View" and not pg.evaluate("document.getElementById('kgGen').classList.contains('founder')"))
    ok("no page errors (no cards)", not errs, errs); pg.close()
    pg, calls, errs = page(b, [1, 4, 6])
    asset_calls = []; pg.on("request", lambda r: asset_calls.append(r.url) if "/assets/nft/" in r.url else None)
    pg.click("#kgNft"); pg.wait_for_timeout(600)
    g = pg.evaluate("[document.querySelectorAll('#genGrid .genCard').length, document.querySelectorAll('#genGrid .genCard.mine').length, document.getElementById('genStatus').textContent, !document.getElementById('genConnect').classList.contains('hidden'), document.getElementById('genGrid').classList.contains('known')]")
    ok("guest opens NFTs: 24 cards, none marked, Connect button, no dimming", g[0] == 24 and g[1] == 0 and "Connect Klever Wallet" in g[2] and g[3] and not g[4], g)
    ok("card pictures load only when the section is opened (small thumbnails)", asset_calls and all("/assets/nft/thumbs/" in u and u.endswith(".webp") for u in asset_calls))
    pg.click("#genConnect"); pg.wait_for_timeout(1500)
    g = pg.evaluate("[[...document.querySelectorAll('#genGrid .genCard.mine')].map(c => +c.dataset.nonce), document.getElementById('genStatus').textContent, document.getElementById('genGrid').classList.contains('known'), !!(window.__signed || window.__tx)]")
    ok("Connect in the section: cards 1, 4 and 6 marked as yours, the rest dimmed, no signature", g[0] == [1, 4, 6] and "you own 3 of the 24 Genesis NFTs" in g[1] and g[2] and not g[3], g)
    pg.check("#genMine"); pg.wait_for_timeout(150)
    ok("'Only my cards' shows just those 3", pg.evaluate("[...document.querySelectorAll('#genGrid .genCard')].filter(c => getComputedStyle(c).display !== 'none').length") == 3)
    ok("the home chip agrees (Holder, 3)", T(pg, "kgGenVal") == "Holder" and T(pg, "kgNftVal") == "3" and not errs, errs)
    pg.close()
    pg, calls, errs = page(b, [1], status=503)
    pg.click("#kgGen"); pg.wait_for_timeout(1500)
    ok("Klever API down: chip says Retry (not Founder), nothing invented", T(pg, "kgGenVal") == "Retry" and T(pg, "kgNftVal") == "View" and not errs, T(pg, "kgGenVal"))
    n0 = len(calls); pg.click("#kgGen"); pg.wait_for_timeout(800)
    ok("tapping Retry reads the cards again", len(calls) > n0 and T(pg, "kgGenVal") == "Retry")
    pg.close()
    pg, calls, errs = page(b, [5], size=(844, 390))
    pg.set_viewport_size({"width": 1024, "height": 768}); pg.wait_for_timeout(200)
    ok("tablets and small laptops in landscape: chip hidden (no room beside the logo)", pg.evaluate("document.getElementById('kgGen').offsetParent === null"))
    pg.set_viewport_size({"width": 844, "height": 390}); pg.wait_for_timeout(200)
    ok("short landscape: chip hidden like NFTs (room for the menu)", pg.evaluate("document.getElementById('kgGen').offsetParent === null") and not errs)
    pg.close()
    b.close()
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
