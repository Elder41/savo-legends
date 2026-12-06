import json, sys
from playwright.sync_api import sync_playwright
REPO=sys.argv[1]; cur={"addr":"klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}; calls=[]; server={}; prof={"level":1}
SDK="export const web={setProvider(){},initialize:async()=>{if(window.__fail) throw new Error(\"rejected\")},getWalletAddress:()=>window.__addr,getProvider(){return {}}};"
def handle(route, req):
    u=req.url
    if "sdk.kleverscan.org" in u: return route.fulfill(status=200,content_type="application/javascript",body=SDK,headers={"access-control-allow-origin":"*"})
    if "workers.dev" in u:
        if u.endswith("/api/auth/challenge"): b={"ok":True,"message":"sign me","nonce":"n1"}
        elif u.endswith("/api/auth/verify"): b={"ok":True,"token":json.loads(req.post_data)["walletAddress"]}
        elif u.endswith("/api/player/profile"): b={"ok":True,"profile":{"level":prof["level"],"xp":0,"wins":0,"selected_hero":"Zarion"},"inventory":{}}
        elif u.endswith("/api/player/battle/start"):
            calls.append(req.headers.get("authorization","")[-4:]); w=req.headers.get("authorization","").split(" ")[-1]; r=server[w]
            b={"ok":True,"version":r["v"],"progress":r["p"]}
        elif u.endswith("/api/player/progress"):
            w=req.headers.get("authorization","").split(" ")[-1]
            if req.method=="GET": r=server.get(w); b={"ok":True,"progress":r and r["p"],"version":r["v"] if r else 0}
            else:
                d=json.loads(req.post_data); v=(server.get(w) or {"v":0})["v"]; server[w]={"p":d["progress"],"v":v+1}; b={"ok":True,"version":v+1}
        else: return route.abort()
        return route.fulfill(status=200,content_type="application/json",body=json.dumps(b),headers={"access-control-allow-origin":"*"})
    return route.continue_() if u.startswith("file://") else route.abort()
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(); pg.route("**/*",handle)
    errs=[]; pg.on("pageerror",lambda e: errs.append(str(e)))
    pg.add_init_script("localStorage.clear();window.__addr='%s';window.kleverWeb={signMessage:async m=>'sig'};const __f=window.fetch;window.fetch=async(u,o)=>{if(window.__slowPut&&o&&o.method==='PUT')await new Promise(r=>setTimeout(r,600));return __f(u,o)};"%cur["addr"])
    pg.goto("file://"+__import__("os").path.abspath(REPO)+"/index.html"); pg.wait_for_timeout(600)
    ev=pg.evaluate; ok=lambda n,c: print(("PASS " if c else "FAIL ")+n)
    st=lambda: ev("document.getElementById('playerAuthStatus').textContent")
    dis=lambda: ev("document.getElementById('signInWalletBtn').disabled")
    pg.on("console",lambda m: print("  console:",m.text[:150]))
    pg.click("#connectWalletBtn"); pg.wait_for_timeout(800); print("  wallet status:",ev("document.getElementById('walletStatus')?.textContent || ''"), errs); ok("sign-in enabled after connect", not dis())
    pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200); print("  status:",st())
    ok("authenticated + button stays disabled", "Wallet authenticated" in st() and dis())
    pg.click("#connectWalletBtn"); pg.wait_for_timeout(500); ok("reconnect same wallet keeps it disabled", dis())
    ev("window.__addr='klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'"); pg.click("#connectWalletBtn"); pg.wait_for_timeout(500)
    ok("other wallet -> enabled again, guest loaded", (not dis()) and ev("savoActiveWallet()") is None)
    # conflict: B local has progress and legacy profile has progress
    ev("localStorage.setItem('savoLegendsV2:wallet:klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', JSON.stringify({level:4,wins:2}))"); prof["level"]=3
    pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200); print("  status:",st())
    ok("conflict reported", "older server profile was not applied" in st() and dis())
    # conflict where D1 already has progress -> loaded + backup message
    ev("window.__addr='klvCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'"); server["klvCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"]={"p":{"level":5,"wins":9},"v":1}
    ev("localStorage.setItem('savoLegendsV2:wallet:klvCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', JSON.stringify({level:2,wins:1}))")
    pg.click("#connectWalletBtn"); pg.wait_for_timeout(500); pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200); print("  status:",st())
    ok("D1 wins and message says browser copy kept in backups", "kept in Local backups" in st() and ev("state.level")==5 and ev("!!localStorage.getItem('savoLegendsV2_preSyncBackup_klvCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC')"))
    # battle flag reset on wallet switch
    ev("savoServer.battleStart()"); pg.wait_for_timeout(300); ev("savoServer.battleStart()"); pg.wait_for_timeout(300)
    n=len(calls)
    ev("window.__addr='klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'"); pg.click("#connectWalletBtn"); pg.wait_for_timeout(500); pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200)
    ev("savoServer.battleStart()"); pg.wait_for_timeout(300)
    print("  battle/start calls:",calls)
    ok("battle registered once per wallet, again after switch", n==1 and len(calls)==2 and calls[1]=="AAAA")
    ev("window.__addr='klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'"); pg.click("#connectWalletBtn"); pg.wait_for_timeout(500)
    ok("back to signed-in A -> stays disabled", dis())
    # connect fails while A is signed in -> session ends
    ev("window.__fail=true")
    pg.click("#connectWalletBtn"); pg.wait_for_timeout(500); print("  status:",st())
    ok("failed connect ends session", ev("savoActiveWallet()") is None and dis() and "connection failed" in st())
    # connect fails while guest progress is being linked -> sign out after the link finishes
    ev("window.__fail=false"); ev("localStorage.removeItem('savoLegendsV2_guestClaimedBy'); localStorage.setItem('savoLegendsV2', JSON.stringify({level:3,wins:4}))")
    ev("window.__addr='klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE'"); pg.click("#connectWalletBtn"); pg.wait_for_timeout(500); pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200)
    pg.on("dialog",lambda d: d.accept()); server.pop("klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE", None)
    ev("window.__slowPut=true"); ev("void (window.__claim = savoClaimGuestProgress())"); ok("claim running", ev("savoIsClaiming()"))
    ev("window.__fail=true"); pg.click("#connectWalletBtn"); pg.wait_for_timeout(150)
    ok("still signed in while linking", ev("savoActiveWallet()")=="klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE" and "after the guest progress link" in st())
    print("  claim:", ev("window.__claim")); pg.wait_for_timeout(800)
    ok("signed out after link finished", ev("savoActiveWallet()") is None and "Signed out" in st() and server["klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE"]["p"]["level"]==3)
    # connect another wallet (F) while E's guest link is running -> refused, E kept, then F works
    ev("window.__fail=false"); G="klvFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF"
    ev("window.__addr='klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE'"); pg.click("#connectWalletBtn"); pg.wait_for_timeout(500); pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200)
    ev("localStorage.removeItem('savoLegendsV2_guestClaimedBy')"); server.pop("klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE", None)
    ev("void (window.__claim = savoClaimGuestProgress())")
    ev("window.__addr='%s'"%G); pg.click("#connectWalletBtn"); pg.wait_for_timeout(150)
    ok("switch refused during link, E kept", ev("savoActiveWallet()")=="klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE" and "still being linked" in st())
    print("  claim:", ev("window.__claim"))
    ok("link saved on E only", server["klvEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE"]["p"]["level"]==3 and G not in server)
    pg.click("#connectWalletBtn"); pg.wait_for_timeout(500)
    ok("after link, switching to F works and F has no E data", ev("savoActiveWallet()") is None and not dis() and ev("state.level")==3 and G not in server)
    pg.click("#signInWalletBtn"); pg.wait_for_timeout(1200); print("  status:",st())
    ok("F signed in clean", ev("savoActiveWallet()")==G and (G not in server or server[G]["p"].get("wins",0)==0))
    print("page errors:",errs); b.close()
