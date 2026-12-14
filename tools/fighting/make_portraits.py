"""Make the HUD portraits of SAVO Fighting Legends from the approved guard pictures.

  python3 tools/fighting/make_portraits.py            # the six main fighters (PNG)
  python3 tools/fighting/make_portraits.py --rivals   # the six rivals, from their recoloured guards (WebP)

Owner, 2026-12-14: portraits are crops of each fighter's approved guard (head and shoulders),
so they are the same art as the poses. Each is a 320x320 transparent PNG; the game paints the
blue/red gradient behind it. Only the piece joined to the body is kept, so a fist that just
peeks in at the edge (Marcus's and Rayan's far hand) is not left floating.

Per fighter: crop size S (smaller = closer; Bruno's head is drawn smaller) and a sideways shift dx.
"""
import numpy as np
from PIL import Image
from scipy import ndimage

FIGHTERS = [("kenji", 280, 10), ("marcus", 280, 10), ("lucia", 280, 10), ("mina", 280, 10), ("bruno", 240, 40), ("rayan", 270, 0)]
RIVALS = {"daiki": "kenji", "dex": "marcus", "ana": "lucia", "jae": "mina", "goran": "bruno", "arthit": "rayan"}   # same crop as the fighter they recolour
OUT = 320

def portrait(src, S, dx):
    im = Image.open(src).convert("RGBA"); A = np.asarray(im)[..., 3] > 128
    top = np.where(A.any(1))[0][0]
    xs = np.where(A[top:top + 100].any(0))[0]; cx = (xs.min() + xs.max()) / 2 + dx   # middle of the head
    x0, y0 = int(cx - S / 2), int(top - 18)
    a = np.array(im.crop((x0, y0, x0 + S, y0 + S)))
    lab, n = ndimage.label(a[..., 3] > 0)
    if n > 1:
        sizes = ndimage.sum(np.ones_like(lab), lab, range(1, n + 1))
        a[(lab != 1 + int(np.argmax(sizes)))] = 0                # keep the body, drop loose bits at the edge
    return Image.fromarray(a).resize((OUT, OUT), Image.LANCZOS)

if __name__ == "__main__":
    import sys
    if "--rivals" in sys.argv:
        crop = {n: (S, dx) for n, S, dx in FIGHTERS}
        for rival, main in RIVALS.items():
            dst = f"assets/fighting/{rival}_portrait.webp"
            portrait(f"assets/fighting/{rival}_01_guardia.webp", *crop[main]).save(dst, quality=90); print(dst)
        sys.exit()
    for name, S, dx in FIGHTERS:
        dst = f"assets/fighting/{name}_portrait.png"
        portrait(f"assets/fighting/{name}_01_guardia.png", S, dx).save(dst, optimize=True); print(dst)
