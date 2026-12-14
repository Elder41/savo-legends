"""SAVO Fighting Legends - NFT metadata for the Genesis collection (cosmetic only), prepared for Klever.

  python3 -I tools/nft/make_metadata.py                      # image = file name (set the real address later)
  python3 -I tools/nft/make_metadata.py --base-uri URI       # image = URI/kenji_comun.jpg (e.g. the IPFS folder)

Owner, 2026-12-14. Writes assets/nft/metadata/{1..24}.json, one per card, and collection.json.
Each token file uses the common NFT metadata layout (name, description, image, attributes with
trait_type/value), plus the image's SHA-256 so anyone can check the picture was not changed.
Nothing here mints, prices or sells anything: no supply, price or royalty is set. The cards give
no combat advantage, and that is written into every token's attributes.
"""
import os, sys, json, hashlib, argparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_nft import FIGHTERS, RARITIES

TICKER = "SAVOFL"   # owner 2026-12-14: collection ticker on Klever (Klever adds its own -XXXX suffix when the collection is created)
OWNER = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr"   # owner 2026-12-14: the SAVO project's official wallet (public address only) owns the collection
# Klever-style blocks (owner 2026-12-14, from Klever's docs as the owner described them; exact field names still to be confirmed
# in Klever's own tool before minting): collection = NFT asset with ticker, owner and logo URI; each NFT = name, royalties,
# hash, attributes and image URI. Royalties stay empty until the owner decides them.
POSE = {"guard": "Guardia", "special": "Golpe especial"}
LOOK = {  # background, frame and effects of each rarity, as drawn by make_nft.py
    "comun": ("Pizarra hexagonal", "Plata", "Sin aura"),
    "rara": ("Rayos azules", "Azul con gemas", "Aura del peleador"),
    "epica": ("Nebulosa de cristales", "Morado con gemas", "Aura intensa y destellos"),
    "legendaria": ("Estallido dorado", "Oro radiante", "Aura dorada, chispas y polvo de oro"),
}
COLOUR = {"#c07aff": "Morado", "#ffd84a": "Amarillo", "#4ab8ff": "Azul", "#7fe3ff": "Celeste", "#7dff9a": "Verde", "#ff6a3d": "Naranja"}

def sha256(path):
    with open(path, "rb") as f: return hashlib.sha256(f.read()).hexdigest()

def build(repo, base_uri=""):
    out = os.path.join(repo, "assets/nft/metadata"); os.makedirs(out, exist_ok=True)
    tokens, n = [], 0
    for key, name, style, special, col, _, _ in FIGHTERS:
        for rk, (label, stars, _, _, pose) in RARITIES.items():
            n += 1; img = f"{key}_{rk}.jpg"; path = os.path.join(repo, "assets/nft", img)
            bg, frame, fx = LOOK[rk]
            meta = {
                "name": f"{name} · {label.capitalize()} #{n:02d}",
                "description": f"{name}, {'luchadora' if name in ('Lucía', 'Mina') else 'luchador'} de {style} de SAVO Fighting Legends, en su versión {label.lower()} de la Colección Génesis. "
                               f"Diseño original del juego con el logo oficial de SAVO. NFT cosmético: no da ninguna ventaja en los combates.",
                "image": (base_uri.rstrip("/") + "/" + img) if base_uri else img,
                "edition": n,
                "attributes": [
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
                ],
                "klever": {
                    "collection": TICKER,
                    "name": f"{name} · {label.capitalize()} #{n:02d}",
                    "uri": (base_uri.rstrip("/") + "/" + img) if base_uri else img,
                    "hash": sha256(path),
                    "royalties": None,
                    "attributes": {"Peleador": name, "Estilo": style, "Especial": special, "Rareza": label.capitalize(), "Estrellas": stars,
                                   "Pose": POSE[pose], "Fondo": bg, "Marco": frame, "Efectos": fx, "Color de aura": COLOUR[col],
                                   "Uso": "Cosmético", "Ventaja en combate": "Ninguna", "Colección": "Génesis"},
                },
                "properties": {
                    "files": [{"uri": (base_uri.rstrip("/") + "/" + img) if base_uri else img, "type": "image/jpeg", "width": 1200, "height": 1600, "sha256": sha256(path)}],
                    "category": "image",
                    "game": "SAVO Fighting Legends",
                    "collection_ticker": TICKER,
                    "cosmetic_only": True,
                    "combat_bonus": None,
                },
            }
            with open(os.path.join(out, f"{n}.json"), "w", encoding="utf-8") as f: json.dump(meta, f, ensure_ascii=False, indent=2); f.write("\n")
            tokens.append({"edition": n, "file": f"{n}.json", "image": img, "fighter": name, "rarity": label.capitalize()})
    coll = {
        "name": "SAVO Fighting Legends · Colección Génesis",
        "description": "Versiones especiales de los seis luchadores originales de SAVO Fighting Legends (Kenji, Marcus, Lucía, Mina, Bruno y Rayan) "
                       "en cuatro rarezas: Común, Rara, Épica y Legendaria. Con el logo oficial de SAVO. Colección cosmética: no da ventajas en los combates.",
        "image": (base_uri.rstrip("/") + "/kenji_legendaria.jpg") if base_uri else "kenji_legendaria.jpg",
        "ticker": TICKER,
        "owner": OWNER,
        "klever": {"type": "NFT", "ticker": TICKER, "name": "SAVO Fighting Legends", "owner": OWNER,
                   "logo_uri": (base_uri.rstrip("/") + "/kenji_legendaria.jpg") if base_uri else "kenji_legendaria.jpg", "royalties": None},
        "blockchain": "Klever (KDA NFT) - pendiente de acuñar",
        "rarities": {RARITIES[k][0].capitalize(): RARITIES[k][1] for k in RARITIES},
        "fighters": [f[1] for f in FIGHTERS],
        "count": n,
        "cosmetic_only": True,
        "not_set_yet": ["supply per card", "permanent image hosting (IPFS pinned or other)", "Klever field names confirmed in Klever's tool", "price", "royalties"],
        "tokens": tokens,
    }
    with open(os.path.join(out, "collection.json"), "w", encoding="utf-8") as f: json.dump(coll, f, ensure_ascii=False, indent=2); f.write("\n")
    return n

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--repo", default="."); ap.add_argument("--base-uri", default="")
    a = ap.parse_args(); print(build(a.repo, a.base_uri), "token files + collection.json in assets/nft/metadata")
