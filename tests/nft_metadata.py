"""Checks the SAVO Fighting Legends NFT cards and their Klever metadata (collection SAVOFL-2RGS).

  python3 tests/nft_metadata.py
"""
import os, sys, json, hashlib, re
from PIL import Image
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); M = os.path.join(R, "assets/nft/metadata"); K = os.path.join(R, "assets/nft/klever")
res = []
def ok(name, cond): res.append(bool(cond)); print(("PASS " if cond else "FAIL ") + name)
FIGHTERS = ["Kenji", "Marcus", "Lucía", "Mina", "Bruno", "Rayan"]; RAR = ["Común", "Rara", "Épica", "Legendaria"]
OWNER = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"; CID = "bafybeialficgdmrcur5jlu536gd52n6nc7huiphr7ducelukng7gg6sqly"
GW = f"https://gateway.pinata.cloud/ipfs/{CID}/"
toks = [json.load(open(os.path.join(M, f"{n}.json"), encoding="utf-8")) for n in range(1, 25)]
raws = [open(os.path.join(K, "data", f"{n}.json"), "rb").read() for n in range(1, 25)]
datas = [json.loads(r) for r in raws]
coll = json.load(open(os.path.join(M, "collection.json"), encoding="utf-8"))
A = lambda t, k: next(a["value"] for a in t["attributes"] if a["trait_type"] == k)

ok("24 cards, 24 Data files and a collection file", len(toks) == len(datas) == 24 and coll["count"] == 24 and len(coll["tokens"]) == 24)
ok("every fighter in every rarity, once", sorted((A(t, "Peleador"), A(t, "Rareza")) for t in toks) == sorted((f, r) for f in FIGHTERS for r in RAR))
ok("only the six original fighters", set(A(t, "Peleador") for t in toks) == set(FIGHTERS) and coll["fighters"] == FIGHTERS)
ok("card n is SAVOFL-2RGS/n, edition n, in the collection's order", all(t["klever"]["nft_id"] == f"SAVOFL-2RGS/{n}" and t["klever"]["nonce"] == t["edition"] == n and t["collection"] == "SAVOFL-2RGS" and coll["tokens"][n - 1]["nft_id"] == f"SAVOFL-2RGS/{n}" for n, t in enumerate(toks, 1)))
ok("each card has name, description, image and attributes", all(t["name"] and t["description"] and t["image"] and len(t["attributes"]) >= 10 for t in toks))
ok("every card is cosmetic with no combat advantage (readable file and on-chain Data)", all(A(t, "Uso") == "Cosmético" and A(t, "Ventaja en combate") == "Ninguna" and t["properties"]["cosmetic_only"] is True and t["properties"]["combat_bonus"] is None and "no da ninguna ventaja" in t["description"] for t in toks) and all(A(d, "Ventaja en combate") == "Ninguna" and "no da ninguna ventaja" in d["description"] for d in datas))
ok("Data file = the card's metadata without the local-only blocks, one line, MIME application/json", all({k: v for k, v in t.items() if k not in ("klever", "properties")} == d and b"\n" not in r and t["klever"]["mime"] == "application/json" for t, d, r in zip(toks, datas, raws)))
ok("Data size and SHA-256 recorded match the files and fit Klever's 1 MB limit", all(t["klever"]["data_bytes"] == len(r) < 4096 and t["klever"]["data_sha256"] == hashlib.sha256(r).hexdigest() for t, r in zip(toks, raws)))
ok("images point to the pinned IPFS folder (https gateway and ipfs://)", all(t["image"] == GW + os.path.basename(t["properties"]["files"][0]["ipfs"]) and t["properties"]["files"][0]["ipfs"].startswith(f"ipfs://{CID}/") and d["files"][0]["uri"] == t["properties"]["files"][0]["ipfs"] for t, d in zip(toks, datas)))
bad = []
for t in toks:
    f = t["properties"]["files"][0]; p = os.path.join(R, "assets/nft", os.path.basename(f["ipfs"]))
    if not os.path.exists(p) or hashlib.sha256(open(p, "rb").read()).hexdigest() != f["sha256"] or Image.open(p).size != (1200, 1600): bad.append(p)
ok(f"each image exists, is 1200x1600 and matches its SHA-256 {bad}", not bad)
kv = coll["klever"]
ok("collection matches Klever: SAVOFL-2RGS, SAVOFightingLegends, NonFungible, max 24, project wallet, logo on IPFS", kv["collection_id"] == "SAVOFL-2RGS" and kv["name"] == "SAVOFightingLegends" and re.fullmatch(r"[A-Za-z0-9]{1,32}", kv["name"]) and re.fullmatch(r"[A-Z0-9]{3,10}", kv["ticker"]) and kv["ticker"] == coll["ticker"] == "SAVOFL" and kv["type"] == "NonFungible" and kv["max_supply"] == 24 and kv["owner"] == coll["owner"] == OWNER and kv["logo"] == GW + "savo-logo.jpg")
ok("royalties as created: 3 % market to the project wallet, everything else 0", kv["royalties"] == {"address": OWNER, "market_percentage": 3, "market_fixed": 0, "transfer_fixed": 0, "ito_percentage": 0, "ito_fixed": 0})
ok("properties as created: no freeze, wipe or pause", kv["properties"] == {"canFreeze": False, "canWipe": False, "canPause": False, "canMint": True, "canBurn": True, "canChangeOwner": True, "canAddRoles": True})
ok("all 24 minted (max supply reached), Data on chain only for card 1, no price",
   kv["minted"] == 24 == kv["max_supply"] and kv["minted_nonces"] == list(range(1, 25)) and kv["metadata_on_chain"] == [1]
   and all(t["klever"]["minted"] for t in toks)
   and all('"price"' not in json.dumps(t) for t in toks) and "price" in coll["not_set_yet"])
MCID = "bafybeidk536oib72rlh57hgdtlgt57jv5xobilkg22caq6jqgr3obb6qla"; MURI = f"https://gateway.pinata.cloud/ipfs/{MCID}"
ok("collection URI 'metadata' points to the IPFS folder of the 24 Data files", kv["uris"] == {"metadata": MURI}
   and coll["ipfs"]["metadata_cid"] == MCID and coll["ipfs"]["metadata_files"] == 24
   and all(t["klever"]["metadata_uri"] == f"{MURI}/{t['klever']['nonce']}" for t in toks))
ok("on-chain record: create, mint 1, update metadata 1, update URIs, in block order", [x["block"] for x in kv["transactions"][:4]] == [35065039, 35065440, 35065808, 35066175]
   and kv["transactions"][1]["tx"] == "776cd06efd5b6fece4d9bc1c31987dc25a5dc4a2e35677ad5c57d8bb4745e9b1"
   and [x.get("tx", "")[:12] for x in kv["transactions"][4:]] == ["033c4df6ac2e", "7b8c99a6c496"])
ok("stars match the rarity (1-4)", all(A(t, "Estrellas") == RAR.index(A(t, "Rareza")) + 1 for t in toks))
lista = open(os.path.join(K, "LISTA.md"), encoding="utf-8").read()
ok("checklist lists the 24 cards with their NFT id and Data hash", all(f"`SAVOFL-2RGS/{n}`" in lista and f"`{hashlib.sha256(raws[n-1]).hexdigest()[:16]}…`" in lista for n in range(1, 25)))
ok("nothing secret in the files (no recovery words, no private key)", not re.search(r"(?i)mnemonic|seed phrase|private.?key|recovery", json.dumps(coll) + lista + "".join(r.decode() for r in raws)))
print(f"{sum(res)}/{len(res)} passed"); sys.exit(0 if all(res) else 1)
