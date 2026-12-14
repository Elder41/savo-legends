"""SAVO Fighting Legends - NFT metadata for the Genesis collection (cosmetic only) on Klever.

  python3 -I tools/nft/make_metadata.py

Owner, 2026-12-14. The collection exists on Klever mainnet as SAVOFL-2RGS (created and signed by the owner).
How Klever NFTs work (checked in klever-go, the chain's own code):
  1. AssetTrigger "Mint" (assetId SAVOFL-2RGS, toAddress, amount) creates the cards with fixed numbers
     SAVOFL-2RGS/1 ... /24. It carries no data. The chain refuses anything past the max supply of 24.
  2. AssetTrigger "UpdateMetadata" (assetId SAVOFL-2RGS/<n>, toAddress = the wallet holding it, mime) stores the
     transaction's Data field as that card's metadata. Only while the card is in that wallet; changeable until
     "StopNFTMetadataChange" is triggered (one-way lock).
Writes:
  assets/nft/metadata/{1..24}.json    full readable metadata of card n (= SAVOFL-2RGS/n)
  assets/nft/metadata/collection.json the collection as it is on Klever
  assets/nft/klever/data/{1..24}.json one-line JSON to paste in the Data field of UpdateMetadata for card n
  assets/nft/klever/LISTA.md          checklist: card, NFT id, mime, data file, size, sha256
Nothing here mints, prices or sells anything. The cards give no combat advantage, and that is written into each card.
"""
import os, sys, json, hashlib, argparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_nft import FIGHTERS, RARITIES

TICKER = "SAVOFL"
COLLECTION_ID = "SAVOFL-2RGS"   # owner 2026-12-14: id Klever gave the collection on mainnet
CHAIN_NAME = "SAVOFightingLegends"   # Klever names allow only letters and digits (no spaces); owner approved this
DISPLAY_NAME = "SAVO Fighting Legends"
OWNER = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"   # SAVO project wallet (public address)
CID = "bafybeialficgdmrcur5jlu536gd52n6nc7huiphr7ducelukng7gg6sqly"   # IPFS folder: savo-logo.jpg + the 24 cards (pinned on Pinata)
GATEWAY = f"https://gateway.pinata.cloud/ipfs/{CID}/"   # https address KleverScan accepted (CORS ok); ipfs:// kept as well
# IPFS folder with files 1..24, each byte-identical to assets/nft/klever/data/<n>.json. Set on the collection as URI "metadata":
# KleverScan (and wallets) read <uri>/<nonce> for each card's image and data.
METADATA_CID = "bafybeidk536oib72rlh57hgdtlgt57jv5xobilkg22caq6jqgr3obb6qla"
METADATA_URI = f"https://gateway.pinata.cloud/ipfs/{METADATA_CID}"
# What has been signed on mainnet by the owner (2026-12-14), as shown on KleverScan. Full hashes only where read in full.
ONCHAIN = [
    {"step": "CreateAsset SAVOFL-2RGS", "block": 35065039, "fee_klv": 20002},
    {"step": "Mint 1 -> SAVOFL-2RGS/1", "block": 35065440, "fee_klv": 4, "tx": "776cd06efd5b6fece4d9bc1c31987dc25a5dc4a2e35677ad5c57d8bb4745e9b1"},
    {"step": "UpdateMetadata SAVOFL-2RGS/1 (data/1.json)", "block": 35065808, "fee_klv": 13.52},
    {"step": "UpdateURIs metadata -> METADATA_URI", "block": 35066175, "fee_klv": 4},
    {"step": "Mint 1 -> SAVOFL-2RGS/2 (no UpdateMetadata: shown via URI metadata)", "tx": "033c4df6ac2ecf440d0aa809bacb40c537d4db016284d60e4dd3371df155c087"},
    {"step": "Mint 22 -> SAVOFL-2RGS/3..24 (no UpdateMetadata)", "tx": "7b8c99a6c496d8af165e0f8493d2a7fa3ab7194a183f32c0249a8f1c70ce9fdc"},
]
MINTED = list(range(1, 25))   # cards that exist on chain (max supply reached)
METADATA_ON_CHAIN = [1]       # only card 1 also has its Data stored on chain; all 24 read it from METADATA_URI/<nonce>
MIME = "application/json"
POSE = {"guard": "Guardia", "special": "Golpe especial"}
LOOK = {  # background, frame and effects of each rarity, as drawn by make_nft.py
    "comun": ("Pizarra hexagonal", "Plata", "Sin aura"),
    "rara": ("Rayos azules", "Azul con gemas", "Aura del peleador"),
    "epica": ("Nebulosa de cristales", "Morado con gemas", "Aura intensa y destellos"),
    "legendaria": ("Estallido dorado", "Oro radiante", "Aura dorada, chispas y polvo de oro"),
}
COLOUR = {"#c07aff": "Morado", "#ffd84a": "Amarillo", "#4ab8ff": "Azul", "#7fe3ff": "Celeste", "#7dff9a": "Verde", "#ff6a3d": "Naranja"}

def sha256(b): return hashlib.sha256(b).hexdigest()
def dump(path, obj, compact=False):
    with open(path, "w", encoding="utf-8") as f:
        if compact: f.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
        else: json.dump(obj, f, ensure_ascii=False, indent=2); f.write("\n")

def build(repo):
    out = os.path.join(repo, "assets/nft/metadata"); kdir = os.path.join(repo, "assets/nft/klever/data")
    os.makedirs(out, exist_ok=True); os.makedirs(kdir, exist_ok=True)
    tokens, rows, n = [], [], 0
    for key, name, style, special, col, _, _ in FIGHTERS:
        for rk, (label, stars, _, _, pose) in RARITIES.items():
            n += 1; img = f"{key}_{rk}.jpg"; nft_id = f"{COLLECTION_ID}/{n}"
            img_hash = sha256(open(os.path.join(repo, "assets/nft", img), "rb").read())
            bg, frame, fx = LOOK[rk]; title = f"{name} · {label.capitalize()} #{n:02d}"
            desc = (f"{name}, {'luchadora' if name in ('Lucía', 'Mina') else 'luchador'} de {style} de SAVO Fighting Legends, "
                    f"en su versión {label.lower()} de la Colección Génesis. Diseño original del juego con el logo oficial de SAVO. "
                    f"NFT cosmético: no da ninguna ventaja en los combates.")
            attrs = [
                {"trait_type": "Colección", "value": "Génesis"},
                {"trait_type": "Peleador", "value": name},
                {"trait_type": "Estilo", "value": style},
                {"trait_type": "Especial", "value": special},
                {"trait_type": "Rareza", "value": label.capitalize()},
                {"trait_type": "Estrellas", "value": stars, "display_type": "number", "max_value": 4},
                {"trait_type": "Pose", "value": POSE[pose]},
                {"trait_type": "Fondo", "value": bg},
                {"trait_type": "Marco", "value": frame},
                {"trait_type": "Efectos", "value": fx},
                {"trait_type": "Color de aura", "value": COLOUR[col]},
                {"trait_type": "Uso", "value": "Cosmético"},
                {"trait_type": "Ventaja en combate", "value": "Ninguna"},
            ]
            # what goes on chain (Data field of UpdateMetadata): the common NFT layout, one line
            data = {"name": title, "description": desc, "image": GATEWAY + img, "edition": n,
                    "collection": COLLECTION_ID, "attributes": attrs,
                    "files": [{"uri": f"ipfs://{CID}/{img}", "type": "image/jpeg", "sha256": img_hash}]}
            dump(os.path.join(kdir, f"{n}.json"), data, compact=True)
            raw = open(os.path.join(kdir, f"{n}.json"), "rb").read()
            meta = dict(data, klever={
                "collection_id": COLLECTION_ID, "nft_id": nft_id, "nonce": n, "mime": MIME, "minted": n in MINTED,
                "metadata_uri": f"{METADATA_URI}/{n}",
                "data_file": f"assets/nft/klever/data/{n}.json", "data_bytes": len(raw), "data_sha256": sha256(raw),
            }, properties={
                "files": [{"uri": GATEWAY + img, "ipfs": f"ipfs://{CID}/{img}", "type": "image/jpeg", "width": 1200, "height": 1600, "sha256": img_hash}],
                "category": "image", "game": DISPLAY_NAME, "collection_ticker": TICKER, "cosmetic_only": True, "combat_bonus": None,
            })
            dump(os.path.join(out, f"{n}.json"), meta)
            tokens.append({"nonce": n, "nft_id": nft_id, "file": f"{n}.json", "image": img, "fighter": name, "rarity": label.capitalize()})
            rows.append(f"| {n} | `{nft_id}` | {name} | {label.capitalize()} | `{MIME}` | `data/{n}.json` | {len(raw)} | `{sha256(raw)[:16]}…` | ☐ |")
    coll = {
        "name": f"{DISPLAY_NAME} · Colección Génesis",
        "description": "Versiones especiales de los seis luchadores originales de SAVO Fighting Legends (Kenji, Marcus, Lucía, Mina, Bruno y Rayan) "
                       "en cuatro rarezas: Común, Rara, Épica y Legendaria. Con el logo oficial de SAVO. Colección cosmética: no da ventajas en los combates.",
        "image": GATEWAY + "savo-logo.jpg",
        "ticker": TICKER,
        "owner": OWNER,
        "klever": {
            "network": "mainnet", "collection_id": COLLECTION_ID, "type": "NonFungible", "name": CHAIN_NAME, "ticker": TICKER,
            "owner": OWNER, "max_supply": 24, "logo": GATEWAY + "savo-logo.jpg", "uris": {"metadata": METADATA_URI},
            "royalties": {"address": OWNER, "market_percentage": 3, "market_fixed": 0, "transfer_fixed": 0, "ito_percentage": 0, "ito_fixed": 0},
            "properties": {"canFreeze": False, "canWipe": False, "canPause": False, "canMint": True, "canBurn": True, "canChangeOwner": True, "canAddRoles": True},
            "minted": len(MINTED), "minted_nonces": MINTED, "metadata_on_chain": METADATA_ON_CHAIN, "transactions": ONCHAIN,
        },
        "ipfs": {"cid": CID, "gateway": GATEWAY, "files": 25, "metadata_cid": METADATA_CID, "metadata_uri": METADATA_URI, "metadata_files": 24},
        "rarities": {RARITIES[k][0].capitalize(): RARITIES[k][1] for k in RARITIES},
        "fighters": [f[1] for f in FIGHTERS],
        "count": n,
        "cosmetic_only": True,
        "not_set_yet": ["price", "Klever Wallet image (shows a placeholder; ticket sent to Klever support; XPort shows the images)", "StopNFTMetadataChange (lock, after the 24 are checked)"],
        "tokens": tokens,
    }
    dump(os.path.join(out, "collection.json"), coll)
    lista = [
        "# SAVO Fighting Legends · Génesis — datos para Klever (SAVOFL-2RGS)", "",
        "Generado por `tools/nft/make_metadata.py`. Nada de esto se ha acuñado. Acuñar requiere la autorización expresa del dueño.", "",
        "1. **Mint**: AssetTrigger · Mint · Asset `SAVOFL-2RGS` · To = wallet del proyecto · Amount = cartas a crear (el número /n sigue el orden).",
        "2. **Update Metadata** (una por carta, mientras está en la wallet del proyecto): Asset `SAVOFL-2RGS/n` · To = wallet del proyecto · "
        f"MIME `{MIME}` · Data = contenido exacto de `data/n.json`.",
        "3. Comprobar las 24 en KleverScan. Solo después, si el dueño lo decide: **Stop NFT Metadata Change** (bloqueo permanente).", "",
        "| n | NFT | Peleador | Rareza | MIME | Data | Bytes | SHA-256 de Data | Hecho |",
        "|---|---|---|---|---|---|---|---|---|", *rows, "",
    ]
    with open(os.path.join(repo, "assets/nft/klever/LISTA.md"), "w", encoding="utf-8") as f: f.write("\n".join(lista))
    return n

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--repo", default=".")
    a = ap.parse_args(); print(build(a.repo), "cards: metadata/{n}.json, klever/data/{n}.json, collection.json, klever/LISTA.md")
