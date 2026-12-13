"""Prepare a fighter pose PNG for SAVO Fighting Legends.

Every pose of one fighter is made at the same scale and with the same anchor, so the
game can swap poses without the fighter jumping: the middle of the feet goes to x=512
and the soles to y=974 of a 1024x1024 transparent PNG.

  python3 tools/fighting/prep_sprite.py IN.png OUT.png [--scale 0.7947]

--scale is source px -> output px. Use the same value for every pose of a fighter
(Kenji: 960/1208, from his guard picture).
"""
import sys, numpy as np
from PIL import Image

def prep(src, dst, scale, size=1024, anchor_x=512, feet_y=974):
    a = np.array(Image.open(src).convert("RGBA")).astype(np.float32)
    A = a[..., 3]
    A[A >= 240] = 255                      # body solid (sources come out ~253)
    A[A < 12] = 0                          # drop the near-invisible haze around the figure
    a[..., 3] = A; a[A == 0, :3] = 0
    ys, xs = np.where(A > 128)
    y1 = ys.max(); feet = np.where((A[y1 - 60:y1 + 1] > 128).any(0))[0]
    fmid = (feet.min() + feet.max()) / 2
    a[..., :3] *= a[..., 3:4] / 255        # premultiply so the edges stay clean when resized
    h, w = A.shape
    r = np.array(Image.fromarray(a.round().astype(np.uint8)).resize((round(w * scale), round(h * scale)), Image.LANCZOS)).astype(np.float32)
    al = r[..., 3:4]; r[..., :3] = np.where(al > 0, np.clip(r[..., :3] * 255 / np.maximum(al, 1), 0, 255), 0)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ox, oy = round(anchor_x - fmid * scale), round(feet_y - (y1 + 1) * scale)
    out.paste(Image.fromarray(r.astype(np.uint8)), (ox, oy))
    o = np.array(out); ys, xs = np.where(o[..., 3] > 128)
    cut = xs.min() == 0 or xs.max() == size - 1 or ys.min() == 0
    out.save(dst, optimize=True)
    print(f"{dst}: {size}x{size}, figure x {xs.min()}-{xs.max()} y {ys.min()}-{ys.max()}" + ("  WARNING: touches the edge" if cut else ""))

if __name__ == "__main__":
    args = sys.argv[1:]; sc = 960 / 1208
    if "--scale" in args: i = args.index("--scale"); sc = float(args[i + 1]); del args[i:i + 2]
    prep(args[0], args[1], sc)
