"""SAVO Fighting Legends - NFT collection cards (cosmetic only, no combat advantage).

  python3 -I tools/nft/make_nft.py . assets/nft [--only kenji,...] [--rarity comun,...]

Output: OUT/{fighter}_{rarity}.jpg, 1200x1600, high-quality JPG (quality 92, no colour subsampling).
Fonts: Lilita One and Nunito (SIL Open Font License), the game's own fonts, in tools/nft/fonts.

Owner, 2026-12-14: special NFT versions of the six original fighters. The fighters are the
approved game pictures used as they are (only scaled, never redrawn or recoloured); the
official SAVO logo is used as it is (only scaled). Rarity changes the card around them:
background, frame, aura, light effects and details.
"""
import sys, os, math, random, argparse
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops

W, H = 1200, 1600
FIGHTERS = [  # file prefix, name, style, special, aura colour (the game's own fx colour), guard file, special file
    ("kenji", "Kenji", "Karate", "Crystal Roundhouse", "#c07aff", "kenji_01_guardia.png", "kenji_08_special.png"),
    ("marcus", "Marcus", "Boxing", "Thunder Rush", "#ffd84a", "marcus_01_guardia.png", "marcus_09_special.png"),
    ("lucia", "Lucía", "Jiu-Jitsu", "Triangle Lock", "#4ab8ff", "lucia_01_guardia.png", "lucia_09_special.png"),
    ("mina", "Mina", "Taekwondo", "Tornado Kick", "#7fe3ff", "mina_01_guardia.png", "mina_08_special.png"),
    ("bruno", "Bruno", "Wrestling", "Mountain Slam", "#7dff9a", "bruno_01_guardia.png", "bruno_09_special.png"),
    ("rayan", "Rayan", "Muay Thai", "Elbow Storm", "#ff6a3d", "rayan_01_guardia.png", "rayan_08_special.png"),
]
RARITIES = {  # key: label, stars, frame colours (main, light, dark), background top/bottom, pose
    "comun": ("COMÚN", 1, ("#aeb6c2", "#e9eef5", "#4a5260"), ("#2a2f3a", "#0d1016"), "guard"),
    "rara": ("RARA", 2, ("#3fa9ff", "#bfe4ff", "#0b3c74"), ("#123a6e", "#060f24"), "guard"),
    "epica": ("ÉPICA", 3, ("#b06bff", "#ead6ff", "#3e1777"), ("#3b1470", "#0c0420"), "special"),
    "legendaria": ("LEGENDARIA", 4, ("#ffcc33", "#fff3c0", "#7a4a00"), ("#4a2a00", "#0d0700"), "special"),
}

def hexc(h, a=255): h = h.lstrip("#"); return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)

def vgrad(top, bot):
    t = np.linspace(0, 1, H)[:, None, None]
    a = np.array(hexc(top)[:3]) * (1 - t) + np.array(hexc(bot)[:3]) * t
    return Image.fromarray(np.broadcast_to(a, (H, W, 3)).astype(np.uint8)).convert("RGBA")

def radial(cx, cy, r, col, alpha):
    yy, xx = np.mgrid[0:H, 0:W]; d = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / r
    m = np.clip(1 - d, 0, 1) ** 1.6 * alpha
    out = np.zeros((H, W, 4), np.uint8); out[..., :3] = hexc(col)[:3]; out[..., 3] = (m * 255).astype(np.uint8)
    return Image.fromarray(out)

def rays(cx, cy, col, n, alpha, width, rnd):
    lay = Image.new("RGBA", (W, H)); d = ImageDraw.Draw(lay); R = 1700
    for i in range(n):
        a = 2 * math.pi * i / n + rnd.uniform(-0.04, 0.04); w = width * rnd.uniform(0.6, 1.3)
        d.polygon([(cx, cy), (cx + R * math.cos(a - w), cy + R * math.sin(a - w)), (cx + R * math.cos(a + w), cy + R * math.sin(a + w))], fill=hexc(col, int(255 * alpha * rnd.uniform(0.5, 1))))
    return lay.filter(ImageFilter.GaussianBlur(6))

def hexgrid(col, alpha):
    lay = Image.new("RGBA", (W, H)); d = ImageDraw.Draw(lay); s = 46
    for row in range(-1, H // int(s * 1.5) + 2):
        for c in range(-1, W // int(s * 1.732) + 2):
            cx = c * s * 1.732 + (row % 2) * s * 0.866; cy = row * s * 1.5
            pts = [(cx + s * math.cos(math.pi / 6 + k * math.pi / 3), cy + s * math.sin(math.pi / 6 + k * math.pi / 3)) for k in range(6)]
            d.polygon(pts, outline=hexc(col, alpha))
    return lay

def sparkles(n, cols, rnd, area, big=False):
    lay = Image.new("RGBA", (W, H)); d = ImageDraw.Draw(lay)
    for _ in range(n):
        x = rnd.uniform(area[0], area[2]); y = rnd.uniform(area[1], area[3]); r = rnd.uniform(1.5, 5 if big else 3.5); c = rnd.choice(cols)
        d.ellipse([x - r, y - r, x + r, y + r], fill=hexc(c, int(rnd.uniform(140, 255))))
        if big and rnd.random() < 0.25:
            L = r * rnd.uniform(5, 9); d.line([x - L, y, x + L, y], fill=hexc(c, 200), width=2); d.line([x, y - L, x, y + L], fill=hexc(c, 200), width=2)
    glow = lay.filter(ImageFilter.GaussianBlur(4))
    return Image.alpha_composite(glow, lay)

def shards(n, col, light, rnd):
    lay = Image.new("RGBA", (W, H)); d = ImageDraw.Draw(lay)
    for _ in range(n):
        x = rnd.uniform(60, W - 60); y = rnd.uniform(160, 1180)
        if 330 < x < 870 and 300 < y < 1150 and rnd.random() < 0.8: continue   # keep the fighter clear
        L = rnd.uniform(30, 90); w = L * rnd.uniform(0.25, 0.4); a = rnd.uniform(0, math.pi)
        pts = [(x + L * math.cos(a), y + L * math.sin(a)), (x + w * math.cos(a + 1.57), y + w * math.sin(a + 1.57)),
               (x - L * math.cos(a), y - L * math.sin(a)), (x - w * math.cos(a + 1.57), y - w * math.sin(a + 1.57))]
        d.polygon(pts, fill=hexc(col, 150), outline=hexc(light, 230))
    return Image.alpha_composite(lay.filter(ImageFilter.GaussianBlur(10)), lay)

def embers(n, cols, rnd):
    lay = Image.new("RGBA", (W, H)); d = ImageDraw.Draw(lay)
    for _ in range(n):
        x = rnd.uniform(40, W - 40); y = rnd.uniform(200, 1250); L = rnd.uniform(6, 22); c = rnd.choice(cols)
        d.line([x, y, x - L * 0.3, y + L], fill=hexc(c, int(rnd.uniform(150, 255))), width=int(rnd.uniform(2, 4)))
    return Image.alpha_composite(lay.filter(ImageFilter.GaussianBlur(3)), lay)

def fighter_img(repo, f):
    im = Image.open(os.path.join(repo, "assets/fighting", f)).convert("RGBA")
    return im.crop(im.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox())

def aura(sprite, col, blur, strength):
    a = sprite.getchannel("A"); pad = blur * 3
    sil = Image.new("RGBA", (sprite.width + 2 * pad, sprite.height + 2 * pad))
    solid = Image.new("RGBA", sprite.size, hexc(col)); solid.putalpha(a); sil.paste(solid, (pad, pad), solid)
    g = sil.filter(ImageFilter.GaussianBlur(blur))
    if strength != 1: g.putalpha(g.getchannel("A").point(lambda v: min(255, int(v * strength))))
    return g, pad

def text_center(d, y, s, font, fill, stroke=0, sfill=None, x=W / 2):
    d.text((x, y), s, font=font, fill=fill, anchor="mm", stroke_width=stroke, stroke_fill=sfill)

def frame(img, main, light, dark, level):
    d = ImageDraw.Draw(img); m = 26
    for i, (col, wd) in enumerate([(dark, 18), (main, 10), (light, 3)]):
        o = m + i * 7; d.rounded_rectangle([o, o, W - o, H - o], radius=46 - i * 6, outline=hexc(col), width=wd)
    if level >= 2:   # corner gems
        for cx, cy in [(m + 34, m + 34), (W - m - 34, m + 34), (m + 34, H - m - 34), (W - m - 34, H - m - 34)]:
            r = 22 + level * 4; d.polygon([(cx, cy - r), (cx + r, cy), (cx, cy + r), (cx - r, cy)], fill=hexc(main), outline=hexc(light), width=4)
            d.polygon([(cx, cy - r * 0.45), (cx + r * 0.45, cy), (cx, cy + r * 0.45), (cx - r * 0.45, cy)], fill=hexc(light))
    if level >= 4:   # outer glow of the legendary frame
        g = Image.new("RGBA", (W, H)); gd = ImageDraw.Draw(g); gd.rounded_rectangle([m, m, W - m, H - m], radius=46, outline=hexc(main, 220), width=16)
        img.alpha_composite(g.filter(ImageFilter.GaussianBlur(14)))

def card(repo, fonts, fx, rk):
    key, name, style, special, col, guard, spec = fx
    label, stars, (main, light, dark), (btop, bbot), pose = RARITIES[rk]
    level = stars; rnd = random.Random(f"{key}-{rk}")
    F = lambda n, s: ImageFont.truetype(os.path.join(fonts, n), s)
    img = vgrad(btop, bbot)
    # ---- background by rarity
    if level == 1:
        img.alpha_composite(hexgrid(light, 22)); img.alpha_composite(radial(W / 2, 760, 620, light, 0.18))
    if level == 2:
        img.alpha_composite(radial(W / 2, 720, 760, main, 0.45)); img.alpha_composite(rays(W / 2, 720, light, 22, 0.10, 0.035, rnd)); img.alpha_composite(hexgrid(light, 18))
    if level == 3:
        for _ in range(5): img.alpha_composite(radial(rnd.uniform(150, W - 150), rnd.uniform(250, 1150), rnd.uniform(300, 520), rnd.choice([main, col, "#ff4fd8"]), 0.35))
        img.alpha_composite(rays(W / 2, 700, light, 28, 0.09, 0.03, rnd)); img.alpha_composite(shards(26, main, light, rnd)); img.alpha_composite(sparkles(140, [light, col, "#ffffff"], rnd, (50, 140, W - 50, 1250), True))
    if level == 4:
        img.alpha_composite(radial(W / 2, 700, 900, main, 0.55)); img.alpha_composite(rays(W / 2, 700, light, 36, 0.16, 0.03, rnd))
        img.alpha_composite(radial(W / 2, 700, 520, col, 0.35)); img.alpha_composite(embers(90, [main, light, "#ff8a1a"], rnd)); img.alpha_composite(sparkles(200, [light, main, "#ffffff"], rnd, (50, 140, W - 50, 1250), True))
    # ---- fighter (original picture, only scaled) on a glowing floor
    sp = fighter_img(repo, spec if pose == "special" else guard)
    # fighter box: below the logo and title (y 350) down to the floor
    k = min(860 / sp.height, 1060 / sp.width); sp = sp.resize((round(sp.width * k), round(sp.height * k)), Image.LANCZOS)
    fx_, fy_ = (W - sp.width) // 2, 1210 - sp.height
    floor = Image.new("RGBA", (W, H)); fd = ImageDraw.Draw(floor); fd.ellipse([W / 2 - 360, 1170, W / 2 + 360, 1250], fill=hexc(col if level >= 3 else main, 110 + 25 * level))
    img.alpha_composite(floor.filter(ImageFilter.GaussianBlur(22)))
    if level >= 2:
        g, pad = aura(sp, col, 18 + 8 * level, 0.6 + 0.35 * level); img.alpha_composite(g, (fx_ - pad, fy_ - pad))
    if level >= 4:
        g, pad = aura(sp, main, 10, 1.6); img.alpha_composite(g, (fx_ - pad, fy_ - pad))
    img.alpha_composite(sp, (fx_, fy_))
    # nothing is drawn on top of the fighter: face, body and clothes stay exactly as in the original picture
    # ---- top: official SAVO logo (as it is, scaled) in a rarity-coloured mount, collection name
    d = ImageDraw.Draw(img); L = 170; lx, ly = (W - L) // 2, 58
    logo = Image.open(os.path.join(repo, "assets/branding/savo-logo-oficial.jpg")).convert("RGBA").resize((L, L), Image.LANCZOS)
    sh = Image.new("RGBA", (W, H)); ImageDraw.Draw(sh).rounded_rectangle([lx - 14, ly - 14, lx + L + 14, ly + L + 14], radius=22, fill=(0, 0, 0, 200)); img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(12)))
    d.rounded_rectangle([lx - 9, ly - 9, lx + L + 9, ly + L + 9], radius=16, fill=hexc(dark), outline=hexc(main), width=5)
    img.alpha_composite(logo, (lx, ly))
    d = ImageDraw.Draw(img)
    text_center(d, ly + L + 46, "FIGHTING LEGENDS", F("LilitaOne.ttf", 46), hexc("#ffffff"), 6, hexc("#000000", 200))
    # ---- bottom panel: name, style, special, rarity
    pan = Image.new("RGBA", (W, H)); pd = ImageDraw.Draw(pan)
    pd.rounded_rectangle([70, 1230, W - 70, H - 70], radius=34, fill=(8, 6, 18, 215), outline=hexc(main, 255), width=4)
    img.alpha_composite(pan); d = ImageDraw.Draw(img)
    text_center(d, 1302, name.upper(), F("LilitaOne.ttf", 104), hexc(light), 7, hexc(dark))
    text_center(d, 1378, f"{style.upper()}  ·  ESPECIAL: {special.upper()}", F("Nunito-Black.ttf", 34), hexc("#ffffff", 235))
    # rarity pill with stars
    rf = F("LilitaOne.ttf", 44); tw = d.textlength(label, font=rf); sw = 40 * stars; pw = tw + sw + 90; px = (W - pw) / 2
    d.rounded_rectangle([px, 1418, px + pw, 1478], radius=30, fill=hexc(main), outline=hexc(light), width=3)
    d.text((px + 34, 1448), label, font=rf, fill=hexc(dark), anchor="lm")
    for i in range(stars):
        cx, cy, r = px + 34 + tw + 30 + 40 * i, 1448, 16
        pts = [(cx + (r if j % 2 == 0 else r * 0.45) * math.cos(-math.pi / 2 + j * math.pi / 5), cy + (r if j % 2 == 0 else r * 0.45) * math.sin(-math.pi / 2 + j * math.pi / 5)) for j in range(10)]
        d.polygon(pts, fill=hexc(dark))
    text_center(d, 1500, "COLECCIÓN GÉNESIS  ·  COSMÉTICO, SIN VENTAJAS DE COMBATE", F("Nunito-ExtraBold.ttf", 22), hexc("#ffffff", 170))
    frame(img, main, light, dark, level)
    return img.convert("RGB")

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("repo"); ap.add_argument("out"); ap.add_argument("--fonts", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts"))
    ap.add_argument("--only", default=""); ap.add_argument("--rarity", default="")
    a = ap.parse_args(); os.makedirs(a.out, exist_ok=True)
    for fx in FIGHTERS:
        if a.only and fx[0] not in a.only.split(","): continue
        for rk in RARITIES:
            if a.rarity and rk not in a.rarity.split(","): continue
            p = os.path.join(a.out, f"{fx[0]}_{rk}.jpg"); card(a.repo, a.fonts, fx, rk).save(p, quality=92, subsampling=0, optimize=True); print(p)
