#!/usr/bin/env python3
"""ABDUCTION INK wall frames: koi + waves, Celestial Sigil, Sci-Fi Metallic Glow, and 4 approved logo ink sheets (BTC/ETH/XRP/APE x 5 finishes).
Outputs 1024x1280 sheets to /workspace/abdink_frames/frames (png) and public/tattoos/wall (webp)."""
import json, struct, io, os
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops
W, H = 1024, 1280
SRC = "/workspace/alienonape/tattoo_work"
OUT = "/workspace/abdink_frames/frames"; os.makedirs(OUT, exist_ok=True)
PUB = "/workspace/unknowns_walkin_env_preview/public/tattoos/wall"; os.makedirs(PUB, exist_ok=True)
OSW = "/usr/share/fonts/truetype/sand-box/google/Oswald/Oswald-VariableFont_wght.ttf"
ORB = "/usr/share/fonts/truetype/sand-box/google/Orbitron/Orbitron-VariableFont_wght.ttf"
def font(path, size, wght=None):
    f = ImageFont.truetype(path, size)
    if wght:
        try: f.set_variation_by_axes([wght])
        except Exception: pass
    return f
def tracked(d, xy, text, f, fill, track=0, anchor="mm"):
    # centered tracked text
    widths = [d.textlength(c, font=f) for c in text]; tot = sum(widths) + track * (len(text) - 1)
    x = xy[0] - tot / 2; y = xy[1]
    for c, w in zip(text, widths):
        d.text((x, y), c, font=f, fill=fill, anchor="lm"); x += w + track
def parse(path):
    b = open(path, "rb").read(); assert b[:4] == b"glTF"
    l = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + l]); o = 20 + l; bl = struct.unpack("<I", b[o:o + 4])[0]
    return j, b[o + 8:o + 8 + bl]
def img(j, bin_, tex):
    im = j["images"][j["textures"][tex["index"]]["source"]]; bv = j["bufferViews"][im["bufferView"]]
    o = bv.get("byteOffset", 0); return Image.open(io.BytesIO(bin_[o:o + bv["byteLength"]]))
def src_name(l, f): return "alien_btc_tattoo_og_trait_v3.glb" if (l, f) == ("btc", "og") else "alien_%s_tattoo_%s_trait.glb" % (l, f)
def chest_art(l, f):
    j, bin_ = parse(os.path.join(SRC, src_name(l, f)))
    mat = next(m for m in j["materials"] if "chest" in m.get("name", "").lower())
    base = img(j, bin_, mat["pbrMetallicRoughness"]["baseColorTexture"]).convert("RGBA")
    out = base
    if "emissiveTexture" in mat:
        em = img(j, bin_, mat["emissiveTexture"]).convert("RGB").resize(base.size)
        ef = mat.get("emissiveFactor", [1, 1, 1])
        e2 = Image.merge("RGB", [ch.point(lambda v, k=k: min(255, int(v * k * 0.5))) for ch, k in zip(em.split(), ef)])
        rgb = ImageChops.add(base.convert("RGB"), e2)
        out = Image.merge("RGBA", (*rgb.split(), base.split()[3]))
    bb = out.split()[3].point(lambda a: 255 if a > 10 else 0).getbbox() or (0, 0, *out.size)
    return out.crop(bb)
def backdrop(c0=(22, 18, 34), c1=(8, 7, 14), glow=None):
    bg = Image.new("RGB", (W, H), c1); px = Image.new("RGB", (W, H), c0)
    m = Image.new("L", (W, H), 0); d = ImageDraw.Draw(m); d.ellipse((W * 0.05, H * 0.1, W * 0.95, H * 0.85), fill=255); m = m.filter(ImageFilter.GaussianBlur(190))
    bg = Image.composite(px, bg, m)
    if glow:
        g = Image.new("RGB", (W, H), glow); m2 = Image.new("L", (W, H), 0); d = ImageDraw.Draw(m2); d.ellipse((W * 0.2, H * 0.25, W * 0.8, H * 0.8), fill=70); m2 = m2.filter(ImageFilter.GaussianBlur(160))
        bg = Image.composite(g, bg, m2)
    return bg
def chrome(im, accent, title, sub, dark=True):
    d = ImageDraw.Draw(im); ink = (240, 238, 246) if dark else (22, 17, 15)
    d.rectangle((26, 26, W - 27, H - 27), outline=accent, width=3); d.rectangle((40, 40, W - 41, H - 41), outline=tuple(int(c * 0.45) for c in accent) if dark else (22, 17, 15), width=1)
    tracked(d, (W / 2, 92), "ABDUCTION INK", font(OSW, 30, 500), ink if not dark else (200, 196, 214), track=14)
    d.line((W / 2 - 60, 128, W / 2 + 60, 128), fill=accent, width=3)
    tracked(d, (W / 2, H - 118), title, font(OSW, 54, 600), accent if dark else (22, 17, 15), track=6)
    tracked(d, (W / 2, H - 66), sub, font(OSW, 27, 400), (190, 186, 205) if dark else (70, 60, 52), track=5)
def save(im, name):
    im.convert("RGB").save(os.path.join(OUT, name + ".png")); im.convert("RGB").save(os.path.join(PUB, name + ".webp"), "WEBP", quality=90, method=6)
    print("saved", name, os.path.getsize(os.path.join(PUB, name + ".webp")))
# ── 1. koi + waves (cream flash paper)
koi = Image.open(SRC + "/full_body_bold_blackwork/koi_waves_solo_fixed.png").convert("RGB")
paper = koi.getpixel((6, 6)); im = Image.new("RGB", (W, H), paper)
kw = W - 120; kh = int(koi.height * kw / koi.width); k2 = koi.resize((kw, kh), Image.LANCZOS)
im.paste(k2, (60, 150 + (H - 150 - 250 - kh) // 2 + 30))
d = ImageDraw.Draw(im); K = (22, 17, 15)
d.rectangle((26, 26, W - 27, H - 27), outline=K, width=6); d.rectangle((44, 44, W - 45, H - 45), outline=K, width=2)
tracked(d, (W / 2, 98), "ABDUCTION INK", font(OSW, 30, 500), (70, 60, 52), track=14); d.line((W / 2 - 60, 134, W / 2 + 60, 134), fill=K, width=4)
tracked(d, (W / 2, H - 126), "KOI & SEIGAIHA", font(OSW, 60, 700), K, track=8)
tracked(d, (W / 2, H - 70), "BOLD BLACKWORK FLASH  ·  RIGHT THIGH", font(OSW, 27, 400), (70, 60, 52), track=5)
save(im, "koi_waves")
# ── 2/3. bodysuits (real renders of the rigged trait on the Alien)
def suit(name, render, accent, title, sub, glow=None, bloom=False):
    bg = backdrop(glow=glow); r = Image.open(render).convert("RGB")
    # fit render height into frame between header and footer
    key0 = Image.new("RGB", r.size, (13, 11, 22)); bb = ImageChops.difference(r, key0).convert("L").point(lambda v: 255 if v > 20 else 0).getbbox(); m = 30
    r = r.crop((max(0, bb[0] - m), max(0, bb[1] - m), min(r.width, bb[2] + m), min(r.height, bb[3] + m)))
    s = min(900 / r.width, 940 / r.height); tw, th = int(r.width * s), int(r.height * s); r = r.resize((tw, th), Image.LANCZOS)
    if bloom:
        # additive halo from the brightest (emissive) pixels so the glow pops
        lum = r.convert("L").point(lambda v: 255 if v > 175 else 0); halo = Image.composite(r, Image.new("RGB", r.size, (0, 0, 0)), lum).filter(ImageFilter.GaussianBlur(14))
        r = ImageChops.add(r, halo.point(lambda v: int(v * 0.8)))
    # the render's own background is flat #0d0b16: key it against the backdrop with a soft multiply/screen so the studio glow shows around the Alien
    key = Image.new("RGB", r.size, (13, 11, 22)); diff = ImageChops.difference(r, key).convert("L").point(lambda v: min(255, v * 12)).filter(ImageFilter.GaussianBlur(1.2))
    x = (W - tw) // 2; y = 150 + (940 - th) // 2
    bg.paste(r, (x, y), diff)
    chrome(bg, accent, title, sub); save(bg, name)
suit("celestial_sigil", "/workspace/abdink_frames/render/hi/body_66_celestial_sigil.png", (255, 138, 216), "CELESTIAL SIGIL", "FULL-BODY BODYSUIT  ·  OG BLACK", glow=(110, 40, 100))
suit("scifi_glow", "/workspace/abdink_frames/render/hi/body_132_scifi_glow.png", (41, 243, 255), "SCI-FI METALLIC GLOW", "METALLIC CIRCUITRY  ·  EMISSIVE GLOW", glow=(10, 80, 100), bloom=True)
# ── 4-7. logo ink sheets
FIN = [("og", "OG BLACK", (236, 234, 242)), ("slime_glow", "RADIOACTIVE SLIME", (141, 255, 43)), ("liquid_chrome", "LIQUID CHROME", (223, 231, 242)), ("bio_cyan", "BIO CYAN", (41, 243, 255)), ("plasma_pink", "PLASMA PINK", (255, 47, 180))]
LOGO = {"btc": ("BTC INK", (247, 147, 26)), "eth": ("ETH INK", (140, 158, 255)), "xrp": ("XRP INK", (223, 231, 242)), "ape": ("APE INK", (255, 210, 74))}
SS = 3
for lg, (title, acc) in LOGO.items():
    bg = backdrop(glow=tuple(int(c * 0.35) for c in acc)); d = ImageDraw.Draw(bg)
    cell = 330; pos = [(W / 2 - 215, 340), (W / 2 + 215, 340), (W / 2 - 215 + 0, 700), (W / 2 + 215, 700), (W / 2, 1030)]
    pos = [(W / 2 - 215, 300), (W / 2 + 215, 300), (W / 2 - 215, 610), (W / 2 + 215, 610), (W / 2, 910)]
    for (f, label, col), (cx, cy) in zip(FIN, pos):
        R = 125
        disc = Image.new("RGBA", (2 * R * SS, 2 * R * SS), (0, 0, 0, 0)); dd = ImageDraw.Draw(disc)
        fill = (198, 202, 212, 255) if f == "og" else (14, 12, 22, 255)
        dd.ellipse((0, 0, 2 * R * SS - 1, 2 * R * SS - 1), fill=fill); dd.ellipse((6 * SS, 6 * SS, 2 * R * SS - 6 * SS, 2 * R * SS - 6 * SS), outline=col + (255,), width=3 * SS)
        art = chest_art(lg, f); s = (2 * R - 70) * SS / max(art.size); art = art.resize((max(1, int(art.width * s)), max(1, int(art.height * s))), Image.LANCZOS)
        if f != "og":
            halo = Image.new("RGBA", disc.size, (0, 0, 0, 0)); halo.paste(art, ((disc.width - art.width) // 2, (disc.height - art.height) // 2), art)
            hb = halo.filter(ImageFilter.GaussianBlur(14 * SS)); disc.alpha_composite(hb); disc.alpha_composite(hb)
        disc.alpha_composite(art, ((disc.width - art.width) // 2, (disc.height - art.height) // 2))
        disc = disc.resize((2 * R, 2 * R), Image.LANCZOS)
        bg.paste(disc, (int(cx - R), int(cy - R)), disc)
        tracked(d, (cx, cy + R + 28), label, font(OSW, 26, 500), col, track=4)
    chrome(bg, acc, title, "OG INK CLAIMS  ·  5 OFF-WORLD FINISHES")
    save(bg, lg + "_ink")
