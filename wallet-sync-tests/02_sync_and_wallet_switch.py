import json, sys, time
from playwright.sync_api import sync_playwright
REPO=sys.argv[1]
server={}; puts=[]; posts=[]; delay={"mine":0}
def handle(route, req):
    url=req.url
    if "workers.dev/api/player/" in url:
        w=req.headers.get("authorization","").split(" ")[-1]
        if url.endswith("/progress"):
            if req.method=="GET":
                r=server.get(w); body={"ok":True,"progress":r["p"] if r else None,"version":r["v"] if r else 0}
            else:
                d=json.loads(req.post_data); puts.append((w[:4],d["progress"]["level"],d["progress"]["wins"]))
                r=server.get(w); v=r["v"] if r else 0
                if d["baseVersion"]!=v: return route.fulfill(status=409,content_type="application/json",body=json.dumps({"ok":False}))
                server[w]={"p":d["progress"],"v":v+1}; body={"ok":True,"version":v+1}
        elif url.endswith("/mine"):
            posts.append((w[:4],"mine")); time.sleep(delay["mine"])
            r=server[w]; r["v"]+=1; r["p"]["miners"]["stone"]+=100
            body={"ok":True,"version":r["v"],"miners":r["p"]["miners"],"miningStats":{"actions":1,"total":100},"drops":{"stone":100,"copper":0,"iron":0,"crystal":0}}
        else:
            posts.append((w[:4],url.split("/api/player/")[1])); body={"ok":False,"error":"x"}
        return route.fulfill(status=200,content_type="application/json",body=json.dumps(body))
    return route.continue_() if url.startswith("file://") else route.abort()
A="klvAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; B="klvBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(); pg.route("**/*",handle)
    pg.add_init_script("if(!sessionStorage.getItem('init')){sessionStorage.setItem('init',1);localStorage.clear();localStorage.setItem('savoLegendsV2',JSON.stringify({level:3,wins:4}))}")
    pg.goto("file://"+__import__("os").path.abspath(REPO)+"/index.html"); pg.wait_for_timeout(400)
    ev=pg.evaluate
    ok=lambda name,c: print(("PASS " if c else "FAIL ")+name)
    r=ev(f"savoSyncProgress('{A}','{A}')"); ok("guest not uploaded to A", r=="empty" and puts==[])
    ev("state.level=4;state.wins=10;save()"); pg.wait_for_timeout(3500); ok("A own play uploaded", puts==[("klvA",4,10)])
    # stale local: same version key, but local lower than server
    server[A]["p"]["wins"]=20; server[A]["p"]["level"]=6
    ev(f"localStorage.setItem('savoLegendsV2:wallet:{A}', JSON.stringify({{level:2,wins:1}}))")
    ev(f"localStorage.setItem('savoProgressVersion:{A}', String({server[A]['v']}))")
    n=len(puts); r=ev(f"savoSyncProgress('{A}','{A}')")
    ok("stale local never uploaded over server", len(puts)==n and r=="loaded" and ev("state.wins")==20)
    ok("stale local backed up", ev(f"!!localStorage.getItem('savoLegendsV2_preSyncBackup_{A}')"))
    r=ev(f"savoSyncProgress('{B}','{B}')"); ok("B starts empty", r=="empty" and ev("state.wins")==0 and B not in server)
    ev("state.wins=1;save()"); pg.wait_for_timeout(3500)
    # switch wallet while mining for A is in flight
    ev(f"savoSyncProgress('{A}','{A}')"); stoneA=ev("state.miners.stone")
    delay["mine"]=1.0
    ev("window._m = savoServerMine()"); pg.wait_for_timeout(100)
    ev(f"savoSyncProgress('{B}','{B}')"); ev("window._m"); pg.wait_for_timeout(1500)
    ok("late mine result for A not applied to B", ev("state.miners.stone")==server[B]["p"]["miners"]["stone"] and ev("savoActiveWallet()")==B)
    ok("A's mine still recorded on A only", server[A]["p"]["miners"]["stone"]==stoneA+100)
    ok("B local key has no A data", ev(f"JSON.parse(localStorage.getItem('savoLegendsV2:wallet:{B}')).miners.stone")==server[B]["p"]["miners"]["stone"])
    ev("savoEndWalletSession()"); ok("sign out -> guest", ev("savoActiveWallet()") is None and ev("state.level")==3)
    ok("no upload while signed out", (ev("state.level=9;save()") or True) and (pg.wait_for_timeout(3500) or True) and all(x[1]!=9 for x in puts))
    b.close()
