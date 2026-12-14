"""Rival colour versions of the approved fighter pictures (owner 2026-12-14, plan "mixto": first the
rivals as recoloured versions of the main fighters, later their own designs one by one).

  python3 tools/fighting/make_rivals.py [RIVAL ...] [--only POSE] [--out DIR]

Only the clothes change colour; faces, skin and the purple SAVO lightning on the cheek stay.
Each rule picks pixels by hue / saturation / value (HSV, hue in degrees) and changes them;
`big` keeps a rule to large patches (cloth), so small bits like eyes, teeth or the cheek
lightning are left alone. Rival pictures are saved as WebP (much smaller than PNG) next to the
originals: assets/fighting/<rival>_<pose>.webp.
"""
import sys, glob, os
import numpy as np
from PIL import Image
from scipy import ndimage

def hsv(a):
    r, g, b = [a[..., i] / 255.0 for i in range(3)]
    mx, mn = np.maximum(np.maximum(r, g), b), np.minimum(np.minimum(r, g), b); d = mx - mn
    h = np.zeros_like(mx); m = d > 1e-6
    rr, gg, bb = m & (mx == r), m & (mx == g) & (mx != r), m & (mx == b) & (mx != r) & (mx != g)
    h[rr] = (60 * ((g - b)[rr] / d[rr])) % 360; h[gg] = 60 * ((b - r)[gg] / d[gg]) + 120; h[bb] = 60 * ((r - g)[bb] / d[bb]) + 240
    s = np.where(mx > 0, d / np.maximum(mx, 1e-6), 0)
    return h, s, mx

def rgb(h, s, v):
    c = v * s; x = c * (1 - np.abs((h / 60) % 2 - 1)); m = v - c; z = np.zeros_like(h); k = (h // 60).astype(int) % 6
    r = np.select([k == 0, k == 1, k == 2, k == 3, k == 4, k == 5], [c, x, z, z, x, c])
    g = np.select([k == 0, k == 1, k == 2, k == 3, k == 4, k == 5], [x, c, c, x, z, z])
    b = np.select([k == 0, k == 1, k == 2, k == 3, k == 4, k == 5], [z, z, x, c, c, x])
    return np.stack([r + m, g + m, b + m], -1) * 255

def inhue(h, lo, hi): return (h >= lo) & (h <= hi) if lo <= hi else (h >= lo) | (h <= hi)

# rule: (hue_lo, hue_hi, sat_min, sat_max, val_min, val_max, big_px, new_hue or None, sat_mul (<0: set to -sat_mul), val_mul)
RIVALS = {
    "daiki":  ("kenji",  [(255, 325, .25, 1, .08, 1, 1500, None, .18, .42),      # purple gi -> charcoal
                          (36, 60, .45, 1, .3, 1, 300, 356, 1.0, .9)]),          # gold trim and belt -> red
    "dex":    ("marcus", [(340, 14, .5, 1, .25, 1, 800, 218, .95, .95),          # red gloves -> blue
                          (36, 60, .45, 1, .3, 1, 300, 0, .08, 1.12)]),          # gold -> white
    "ana":    ("lucia",  [(195, 250, .3, 1, .08, 1, 1500, None, .12, .32),       # blue gi -> black
                          (255, 325, .25, 1, .15, 1, 1500, 44, 1.0, 1.0)]),      # purple belt -> gold
    "jae":    ("mina",   [(255, 325, .25, 1, .15, 1, 300, 356, 1.0, .9),         # purple S -> red
                          (0, 360, 0, .2, .3, 1, 1500, 222, -.62, .5),           # white dobok -> navy blue
                          (190, 335, 0, .4, .3, 1, 800, 222, -.62, .5)]),        # its lilac / grey-blue shading too
    "goran":  ("bruno",  [(62, 178, .18, 1, .08, 1, 200, 356, 1.0, .9)]),        # green singlet -> red
    "arthit": ("rayan",  [(340, 14, .5, 1, .25, 1, 600, 218, .95, .95),          # red armbands -> blue
                          (36, 60, .45, 1, .3, 1, 600, 356, 1.0, .85)]),         # gold flames and belt -> red
}

def recolor(img, rules):
    a = np.array(img.convert("RGBA")).astype(np.float32); al = a[..., 3] > 0
    h, s, v = hsv(a); H, Sx, V = h.copy(), s.copy(), v.copy()
    for lo, hi, s0, s1, v0, v1, big, nh, sm, vm in rules:
        m = al & inhue(h, lo, hi) & (s >= s0) & (s <= s1) & (v >= v0) & (v <= v1)
        if big:
            lab, n = ndimage.label(ndimage.binary_closing(m, iterations=2))
            if n:
                sz = ndimage.sum(np.ones_like(lab), lab, range(1, n + 1)); keep = np.isin(lab, 1 + np.nonzero(sz >= big)[0])
                m &= keep
                # take in the soft shading at the edges of each patch (else it stays as light speckles)
                grow = ndimage.binary_dilation(m, iterations=3) & al & (s <= s1 + .12) & (v >= v0 - .25)
                if nh == 222: m = ndimage.binary_closing(m | grow, iterations=2) & al & ((s <= s1 + .15) | inhue(h, 190, 335)) & ~(inhue(h, 8, 50) & (s > .18))   # not skin
        if nh is not None: H[m] = nh
        Sx[m] = -sm if sm < 0 else np.clip(s[m] * sm, 0, 1); V[m] = np.clip(v[m] * vm, 0, 1)   # sat_mul < 0: set that saturation
    a[..., :3] = rgb(H, Sx, V)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))

if __name__ == "__main__":
    args = sys.argv[1:]; only = out = None
    if "--only" in args: i = args.index("--only"); only = args[i + 1]; del args[i:i + 2]
    if "--out" in args: i = args.index("--out"); out = args[i + 1]; del args[i:i + 2]
    for rv in args or RIVALS:
        base, rules = RIVALS[rv]
        for src in sorted(glob.glob(f"assets/fighting/{base}_*.png")):
            pose = os.path.basename(src)[len(base) + 1:-4]
            if pose == "portrait" or (only and not pose.startswith(only)): continue
            dst = os.path.join(out or "assets/fighting", f"{rv}_{pose}.webp")
            recolor(Image.open(src), rules).save(dst, "WEBP", quality=88, method=6); print(dst)
