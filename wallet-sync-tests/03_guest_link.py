import json, sys
from playwright.sync_api import sync_playwright
REPO=sys.argv[1]; server={}; puts=[]
def handle(route, req):
    url=req.url
    if "workers.dev/api/player/progress" in url:
        w=req.headers.get("authorization","").split(" ")[-1]
        if req.method=="GET":
            r=server.get(w); body={"ok":True,"progress":r["p"] if r else None,"version":r["v"] if r else 0}
        else:
            d=json.loads(req.post_data); puts.append((w[:4],d["progress"]["level"]))
            r=server.get(w); v=r["v"] if r else 0
            if d["baseVersion"]!=v: return route.fulfill(status=409,content_type="application/json",body="{}")
            server[w]={"p":d["progress"],"v":v+1}; body={"ok":True,"version":v+1}
        return route.fulfill(status=200,content_type="application/json",body=json.dumps(body))
    return route.continue_() if url.startswith("file://") else route.abort()
A="klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; B="klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(); pg.route("**/*",handle)
    errs=[]; pg.on("pageerror",lambda e: errs.append(str(e)))
    pg.on("dialog",lambda d: d.accept())
    pg.add_init_script("if(!sessionStorage.getItem('i')){sessionStorage.setItem('i',1);localStorage.clear();localStorage.setItem('savoLegendsV2',JSON.stringify({level:3,wins:4}))}")
    pg.goto("file://"+__import__("os").path.abspath(REPO)+"/index.html"); pg.wait_for_timeout(500)
    ev=pg.evaluate; ok=lambda n,c: print(("PASS " if c else "FAIL ")+n)
    ok("claim needs sign-in", "Sign in" in ev("savoClaimGuestProgress()"))
    server[B]={"p":{"level":5,"wins":30,"miners":{"stone":0,"copper":0,"iron":0,"crystal":0,"pickaxe":1}},"v":1}
    ev(f"savoSyncProgress('{B}','{B}')")
    msg=ev("savoClaimGuestProgress()"); ok("claim refused when wallet has server progress", "already has saved progress" in msg and server[B]["p"]["wins"]==30 and ev("state.wins")==30)
    ev(f"savoSyncProgress('{A}','{A}')"); n=len(puts)
    msg=ev("savoClaimGuestProgress()"); ok("claim to empty wallet A", "linked" in msg and server[A]["p"]["level"]==3 and ev("state.wins")==4)
    ok("guest key untouched", ev("JSON.parse(localStorage.getItem('savoLegendsV2')).level")==3)
    ev(f"savoSyncProgress('{B}','{B}')")
    ok("cannot claim twice", "already linked" in ev("savoClaimGuestProgress()"))
    print("page errors (excluding blocked Klever SDK):",[e for e in errs])
    ok("game functions present", ev("['renderHeroes','update','updateMiner','save','tab'].every(f=>typeof window[f]==='function'||typeof eval(f)==='function')"))
    b.close()
