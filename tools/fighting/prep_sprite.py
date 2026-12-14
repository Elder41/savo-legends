"""Prepare a fighter pose PNG for SAVO Fighting Legends.

Every pose of one fighter is made at the same scale and with the same anchor, so the
game can swap poses without the fighter jumping: the middle of the feet goes to x=512
and the soles to y=974 of a 1024x1024 transparent PNG.

  python3 tools/fighting/prep_sprite.py IN.png OUT.png [--scale 0.7947]

--scale is source px -> output px. Use the same value for every pose of a fighter
(Kenji: 960/1208, from his guard picture).

--anchor SRC_X OUT_X  for a pose on one foot: put source column SRC_X (the middle of the
standing ankle) at output column OUT_X (where that same foot is in the guard picture),
so the fighter does not slide when the pose changes. Kenji's kick: --anchor 292 244.

--checker  the picture has the checkerboard painted in instead of real transparency: remove it.
--holes    with --checker: also remove checkerboard closed in by the figure (gap between arm and body).
Marcus's knee: --checker --holes --anchor 431.5 208 --height 1064.
Lucía's guard: --checker --holes --scale 0.74 (a little shorter than Kenji, head the same size).
Lucía's hit: same, then four small checkerboard gaps (between the fingers and between hair strands) were cut by hand.
Lucía's knockdown: --scale 0.70 --width 1280 --center (head, belt and feet checked against her guard).
Lucía's elbow: --checker --holes --scale 0.74, then one thin checkerboard sliver in the hair was cut by hand.
Lucía's knee (real transparency, other framing): --scale 0.67 --anchor 165 161 --height 1084.
Lucía's grab: --checker --holes --scale 0.74, then the gap between the arms and two slivers in the braid were cut by hand.
Lucía's special (real transparency, deeper stance): --scale 0.68 (head and belt checked against her guard).
Mina's guard: --checker --holes --scale 0.74 (same height and head size as Lucía).
Mina's punch: --checker --holes --scale 0.74.
Mina's kick (real transparency): --scale 0.74 --anchor 225 210 (standing foot on her guard's back foot).
Mina's hit (real transparency): --scale 0.74.
Mina's knockdown (real transparency): --scale 0.70 --width 1280 --center (head checked against her guard).
Mina's elbow: --checker --holes --scale 0.74, then thin checkerboard slivers between the strands of the bun were cut by hand.
Mina's knee (real transparency): --scale 0.74 --anchor 371 210 (standing foot on her guard's back foot).
Mina's Tornado Kick (real transparency, in the air): --scale 0.74 --anchor 470 700 --width 1400 (belt knot over the middle).
Bruno's guard (white background, --checker cuts it too): --checker --scale 0.80 (as tall as Kenji, wider).
Bruno's punch (real transparency): --scale 0.80.
Bruno's kick (real transparency, stands up): --scale 0.80 --anchor 181 137 --height 1084 (standing foot on his guard's back foot).
Bruno's hit: --checker --holes --scale 0.80 --height 1084 (head thrown back).
Bruno's knockdown (real transparency): --scale 0.76 --width 1400 --center (head checked against his guard).
Bruno's elbow (real transparency): --scale 0.80 --height 1084 (raised arm).
Bruno's knee (real transparency, stands up): --scale 0.80 --anchor 302 137 --height 1084 (standing foot on his guard's back foot).
Bruno's grab (real transparency, 1254 px picture drawn bigger): --scale 0.75 (head checked against his guard).
Bruno's Mountain Slam (real transparency, 1254 px picture like the grab): --scale 0.75.
Rayan's guard (1254 px picture): --checker --holes --scale 0.80 (as tall as Kenji).
Rayan's punch (long arm): --checker --holes --scale 0.80 --width 1200 --height 1084 (feet stay in the middle).
Rayan's kick: --checker --holes --scale 0.80 --anchor 404 474 --width 1400 (standing foot on his guard's back foot: 286 - 512 + 700), then a checkerboard sliver by the back armband was cut by hand.
Rayan's hit (real transparency, drawn bigger than his guard): --scale 0.68 (head, belt and ankle wraps checked against his guard).
Rayan's knockdown (real transparency): --scale 0.66 --width 1400 --center (head and ankle wraps checked against his guard).
Rayan's elbow (real transparency, drawn a little bigger): --scale 0.74 (head, belt and ankle wraps checked against his guard).
Rayan's knee (real transparency, stands up): --scale 0.78 --anchor 369 286 --height 1084 (standing foot on his guard's back foot).
Rayan's Elbow Storm finishing kick (real transparency): --scale 0.80 --anchor 410 474 --width 1400 --height 1084 (standing foot on his guard's back foot).

--height H  a taller picture (W x H) for a pose that stands higher than 1024 allows at the
fighter's scale; the floor stays 50 px above the bottom edge (the game reads it that way).
Marcus's kick: --checker --anchor 271.5 208 --height 1064.

--width W  without --center or --anchor: a wider picture with the middle of the feet at W/2.
--width W --center  for a lying pose that is longer than 1024: a W x 1024 picture with the
middle of the body at the middle (Kenji's knockdown: --scale 0.604 --width 1152 --center;
0.604 = guard scale x 0.76, checked by head, glove and foot size against the guard).
"""
import sys, numpy as np
from PIL import Image, ImageFilter

def remove_checker(img, holes=False):
    """Some generated pictures come with the grey-and-white 'transparent' checkerboard painted in
    (RGB, no alpha). Cut it away: light colourless pixels joined to the border are background.
    holes=True: also cut checkerboard closed in by the figure (a gap between arm and body), told
    from white clothes by being a mix of light and grey squares."""
    from scipy import ndimage
    a = np.array(img.convert("RGB")).astype(int)
    bgcol = (a.min(2) >= 196) & (a.max(2) - a.min(2) <= 18)   # grey squares near the figure can be shaded down to ~210
    lab, n = ndimage.label(bgcol)
    border = np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]]); border = border[border > 0]
    if holes:
        mn = a.min(2); size = ndimage.sum(bgcol, lab, range(1, n + 1))
        grey = ndimage.sum(bgcol & (mn < 228), lab, range(1, n + 1)) / np.maximum(size, 1)
        border = np.union1d(border, np.where((size >= 300) & (grey >= 0.25) & (grey <= 0.75))[0] + 1)
    fg = ~np.isin(lab, border)
    fg = ndimage.binary_opening(fg, iterations=1)
    lab2, n2 = ndimage.label(fg); fg = lab2 == (np.argmax(ndimage.sum(fg, lab2, range(1, n2 + 1))) + 1)
    fg = ndimage.binary_erosion(fg, iterations=2)          # eat the light fringe
    out = Image.fromarray(a.astype(np.uint8)).convert("RGBA")
    out.putalpha(Image.fromarray((fg * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.8)))
    return out

def prep(src, dst, scale, size=1024, anchor_x=512, feet_y=974, anchor=None, width=None, center=False, checker=False, height=None, holes=False):
    if width and anchor_x == 512: anchor_x = width / 2   # a wider picture is still centred on the feet
    width = width or size
    if height: size, feet_y = height, height - 50
    im = Image.open(src)
    if checker: im = remove_checker(im, holes)
    a = np.array(im.convert("RGBA")).astype(np.float32)
    A = a[..., 3]
    A[A >= 240] = 255                      # body solid (sources come out ~253)
    A[A < 12] = 0                          # drop the near-invisible haze around the figure
    a[..., 3] = A; a[A == 0, :3] = 0
    ys, xs = np.where(A > 128)
    y1 = ys.max(); feet = np.where((A[y1 - 60:y1 + 1] > 128).any(0))[0]
    fmid = (feet.min() + feet.max()) / 2
    if anchor: fmid, anchor_x = anchor
    if center: fmid, anchor_x = (xs.min() + xs.max()) / 2, width / 2
    a[..., :3] *= a[..., 3:4] / 255        # premultiply so the edges stay clean when resized
    h, w = A.shape
    r = np.array(Image.fromarray(a.round().astype(np.uint8)).resize((round(w * scale), round(h * scale)), Image.LANCZOS)).astype(np.float32)
    al = r[..., 3:4]; r[..., :3] = np.where(al > 0, np.clip(r[..., :3] * 255 / np.maximum(al, 1), 0, 255), 0)
    out = Image.new("RGBA", (width, size), (0, 0, 0, 0))
    ox, oy = round(anchor_x - fmid * scale), round(feet_y - (y1 + 1) * scale)
    out.paste(Image.fromarray(r.astype(np.uint8)), (ox, oy))
    o = np.array(out); ys, xs = np.where(o[..., 3] > 128)
    cut = xs.min() == 0 or xs.max() == width - 1 or ys.min() == 0
    out.save(dst, optimize=True)
    print(f"{dst}: {width}x{size}, figure x {xs.min()}-{xs.max()} y {ys.min()}-{ys.max()}" + ("  WARNING: touches the edge" if cut else ""))

if __name__ == "__main__":
    args = sys.argv[1:]; sc = 960 / 1208
    if "--scale" in args: i = args.index("--scale"); sc = float(args[i + 1]); del args[i:i + 2]
    an = None
    if "--anchor" in args: i = args.index("--anchor"); an = (float(args[i + 1]), float(args[i + 2])); del args[i:i + 3]
    wd = None
    if "--width" in args: i = args.index("--width"); wd = int(args[i + 1]); del args[i:i + 2]
    ht = None
    if "--height" in args: i = args.index("--height"); ht = int(args[i + 1]); del args[i:i + 2]
    ck = "--checker" in args
    if ck: args.remove("--checker")
    ho = "--holes" in args
    if ho: args.remove("--holes")
    ce = "--center" in args
    if ce: args.remove("--center")
    prep(args[0], args[1], sc, anchor=an, width=wd, center=ce, checker=ck, height=ht, holes=ho)
