import json, sys, time
from playwright.sync_api import sync_playwright
REPO=sys.argv[1]; server={}; mode={"fail":None,"delay":0}
def handle(route, req):
    url=req.url
    if "workers.dev/api/player/" in url:
        w=req.headers.get("authorization","").split(" ")[-1]
        if url.endswith("/progress"):
            if req.method=="GET":
                r=server.get(w); body={"ok":True,"progress":r["p"] if r else None,"version":r["v"] if r else 0}
            else:
                time.sleep(mode["delay"])
                if mode["fail"]=="500": return route.fulfill(status=500,body="{}")
                if mode["fail"]=="lost":
                    d=json.loads(req.post_data); server[w]={"p":d["progress"],"v":1}; return route.abort()
                d=json.loads(req.post_data); r=server.get(w); v=r["v"] if r else 0
                server[w]={"p":d["progress"],"v":v+1}; body={"ok":True,"version":v+1}
        else: body={"ok":False,"error":"x"}
        return route.fulfill(status=200,content_type="application/json",body=json.dumps(body))
    return route.continue_() if url.startswith("file://") else route.abort()
A="klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; B="klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"; C="klvCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(); pg.route("**/*",handle)
    errs=[]; pg.on("pageerror",lambda e: errs.append(str(e))); pg.on("dialog",lambda d: d.accept())
    pg.add_init_script("if(!sessionStorage.getItem('i')){sessionStorage.setItem('i',1);localStorage.clear();localStorage.setItem('savoLegendsV2',JSON.stringify({level:3,wins:4}))}")
    pg.goto("file://"+__import__("os").path.abspath(REPO)+"/index.html"); pg.wait_for_timeout(400)
    ev=pg.evaluate; ok=lambda n,c: print(("PASS " if c else "FAIL ")+n)
    # server error -> nothing linked, retry allowed
    ev(f"savoSyncProgress('{A}','{A}')"); mode["fail"]="500"
    m=ev("savoClaimGuestProgress()"); ok("500 -> nothing linked, state restored, retry allowed", "could not" in m and ev("state.level")==1 and ev("localStorage.getItem('savoLegendsV2_guestClaimedBy')") is None)
    # lost answer -> mark kept (no second wallet)
    mode["fail"]="lost"; m=ev("savoClaimGuestProgress()")
    ok("lost answer -> mark kept", ev("localStorage.getItem('savoLegendsV2_guestClaimedBy')")==A)
    mode["fail"]=None; ev(f"savoSyncProgress('{B}','{B}')")
    ok("cannot then link to wallet B", "already linked" in ev("savoClaimGuestProgress()") and B not in server)
    # lock: switching wallet / mining during link
    ev("localStorage.removeItem('savoLegendsV2_guestClaimedBy')"); mode["delay"]=1.0
    ev(f"savoSyncProgress('{C}','{C}')")
    mode["delay"]=0
    res=ev("""(async()=>{const c=savoClaimGuestProgress(); let sw='none', act='none';
      try{savoBeginWalletSession('%s')}catch(e){sw=e.message}
      await savoServerMine(); act=document.getElementById('mineLog').textContent;
      const m=await c; return {sw,act,m,active:savoActiveWallet()}})()"""%B)
    print(res)
    ok("wallet switch blocked during link", "being linked" in res["sw"])
    ok("mining blocked during link", "being linked" in res["act"])
    ok("link to C completes", "linked" in res["m"] and server[C]["p"]["level"]==3 and res["active"]==C)
    print("page errors:",errs)
    b.close()
