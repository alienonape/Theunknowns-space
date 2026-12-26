#!/usr/bin/env python3
"""ABDUCTION INK: copy the 20 approved trait GLBs into public/tattoos/glb and bake flash thumbnails from each GLB's own chest ink texture."""
import json, struct, io, os, shutil, sys
from PIL import Image
SRC = "/workspace/alienonape/tattoo_work"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GLB = os.path.join(ROOT, "public/tattoos/glb"); FL = os.path.join(ROOT, "public/tattoos/flash")
os.makedirs(GLB, exist_ok=True); os.makedirs(FL, exist_ok=True)
LOGOS = ["btc", "eth", "xrp", "ape"]; FIN = ["og", "slime_glow", "liquid_chrome", "bio_cyan", "plasma_pink"]
def src_name(l, f):
    return "alien_btc_tattoo_og_trait_v3.glb" if (l, f) == ("btc", "og") else "alien_%s_tattoo_%s_trait.glb" % (l, f)
def parse(path):
    b = open(path, "rb").read(); assert b[:4] == b"glTF"
    l = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + l]); o = 20 + l; bl = struct.unpack("<I", b[o:o + 4])[0]
    return j, b[o + 8:o + 8 + bl]
def img(j, bin_, tex):
    im = j["images"][j["textures"][tex["index"]]["source"]]; bv = j["bufferViews"][im["bufferView"]]
    o = bv.get("byteOffset", 0); return Image.open(io.BytesIO(bin_[o:o + bv["byteLength"]]))
missing = []
for l in LOGOS:
    for f in FIN:
        s = os.path.join(SRC, src_name(l, f)); d = os.path.join(GLB, "alien_%s_tattoo_%s_trait.glb" % (l, f))
        if not os.path.exists(s) or os.path.getsize(s) < 10000: missing.append(src_name(l, f)); continue
        try: j, bin_ = parse(s)
        except Exception as e: missing.append(src_name(l, f) + " (unreadable: %s)" % e); continue
        if not (os.path.exists(d) and os.path.getsize(d) == os.path.getsize(s)): shutil.copyfile(s, d)
        mat = next(m for m in j["materials"] if "chest" in m.get("name", "").lower())
        base = img(j, bin_, mat["pbrMetallicRoughness"]["baseColorTexture"]).convert("RGBA")
        out = base
        if "emissiveTexture" in mat:
            em = img(j, bin_, mat["emissiveTexture"]).convert("RGB").resize(base.size)
            ef = mat.get("emissiveFactor", [1, 1, 1])
            from PIL import ImageChops
            e2 = Image.merge("RGB", [ch.point(lambda v, k=k: min(255, int(v * k * 0.3))) for ch, k in zip(em.split(), ef)])
            rgb = ImageChops.add(base.convert("RGB"), e2)
            out = Image.merge("RGBA", (*rgb.split(), base.split()[3]))
        bb = out.split()[3].point(lambda a: 255 if a > 10 else 0).getbbox() or (0, 0, *out.size)
        out = out.crop(bb); w, h = out.size; s2 = int(max(w, h) * 1.12)
        can = Image.new("RGBA", (s2, s2), (0, 0, 0, 0)); can.paste(out, ((s2 - w) // 2, (s2 - h) // 2)); can = can.resize((256, 256), Image.LANCZOS)
        can.save(os.path.join(FL, "%s_%s.webp" % (l, f)), "WEBP", quality=90, method=6)
        print("ok", l, f, os.path.getsize(d))
print("MISSING", len(missing), missing)
