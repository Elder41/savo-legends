"""Checks the SAVO Fighting Legends NFT cards and their Klever-ready metadata.

  python3 tests/nft_metadata.py
"""
import os, sys, json, hashlib
from PIL import Image
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); M = os.path.join(R, "assets/nft/metadata")
res = []
def ok(name, cond): res.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name)
FIGHTERS = ["Kenji", "Marcus", "Lucía", "Mina", "Bruno", "Rayan"]; RAR = ["Común", "Rara", "Épica", "Legendaria"]
toks = [json.load(open(os.path.join(M, f"{n}.json"), encoding="utf-8")) for n in range(1, 25)]
coll = json.load(open(os.path.join(M, "collection.json"), encoding="utf-8"))
ok("24 token files and a collection file", len(toks) == 24 and coll["count"] == 24 and len(coll["tokens"]) == 24)
A = lambda t, k: next(a["value"] for a in t["attributes"] if a["trait_type"] == k)
ok("every fighter in every rarity, once", sorted((A(t, "Peleador"), A(t, "Rareza")) for t in toks) == sorted((f, r) for f in FIGHTERS for r in RAR))
ok("only the six original fighters", set(A(t, "Peleador") for t in toks) == set(FIGHTERS) and coll["fighters"] == FIGHTERS)
ok("each token has name, description, image and attributes", all(t["name"] and t["description"] and t["image"] and len(t["attributes"]) >= 10 for t in toks))
ok("every token is cosmetic with no combat advantage", all(A(t, "Uso") == "Cosmético" and A(t, "Ventaja en combate") == "Ninguna" and t["properties"]["cosmetic_only"] is True and t["properties"]["combat_bonus"] is None and "no da ninguna ventaja" in t["description"] for t in toks))
ok("collection ticker is SAVOFL (3-10 capital letters or digits) on the collection and every token", coll["ticker"] == "SAVOFL" and all(t["properties"]["collection_ticker"] == "SAVOFL" for t in toks) and __import__("re").fullmatch(r"[A-Z0-9]{3,10}", coll["ticker"]) and "ticker" not in coll["not_set_yet"])
ok("the collection belongs to the SAVO project wallet (public address only)", coll["owner"] == coll["klever"]["owner"] == "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr" and coll["klever"]["type"] == "NFT" and coll["klever"]["ticker"] == "SAVOFL")
ok("each NFT has the Klever block: collection, name, image URI, image hash, attributes; royalties still empty", all(t["klever"]["collection"] == "SAVOFL" and t["klever"]["name"] == t["name"] and t["klever"]["uri"] == t["image"] and t["klever"]["hash"] == t["properties"]["files"][0]["sha256"] and t["klever"]["royalties"] is None and t["klever"]["attributes"]["Peleador"] == A(t, "Peleador") and t["klever"]["attributes"]["Ventaja en combate"] == "Ninguna" for t in toks))
ok("nothing secret in the files (no recovery words, no private key)", not __import__("re").search(r"(?i)mnemonic|seed phrase|private.?key|\b[0-9a-f]{64}\b(?!\")", json.dumps(coll)))
ok("stars match the rarity (1-4)", all(A(t, "Estrellas") == RAR.index(A(t, "Rareza")) + 1 for t in toks))
bad = []
for t in toks:
    f = t["properties"]["files"][0]; p = os.path.join(R, "assets/nft", os.path.basename(f["uri"]))
    if not os.path.exists(p) or hashlib.sha256(open(p, "rb").read()).hexdigest() != f["sha256"] or Image.open(p).size != (1200, 1600): bad.append(p)
ok(f"each image exists, is 1200x1600 and matches its SHA-256 {bad}", not bad)
ok("no price or supply set and royalties empty (nothing for sale yet)", all(k not in json.dumps(toks) for k in ['"price"', '"supply"']) and all(t["klever"]["royalties"] is None for t in toks) and coll["klever"]["royalties"] is None and "price" in coll["not_set_yet"] and "royalties" in coll["not_set_yet"])
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
