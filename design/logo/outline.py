"""Outline text in Bricolage Grotesque to SVG path data. usage: outline.py font.ttf out.json"""
import sys, json
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

src, out = sys.argv[1], sys.argv[2]
jobs = {
    "word": ("skillet", 800, 96, -0.035),
    "tag": ("Team Claude skills that earn their way in", 500, 24, -0.01),
}
res = {}
for key, (text, wght, opsz, track) in jobs.items():
    f = instantiateVariableFont(TTFont(src), {"wght": wght, "opsz": opsz, "wdth": 100})
    upm = f["head"].unitsPerEm
    cmap = f.getBestCmap(); gs = f.getGlyphSet(); hmtx = f["hmtx"]
    pen = SVGPathPen(gs)
    x = 0
    for ch in text:
        g = cmap[ord(ch)]
        # flip y: font units are y-up
        gs[g].draw(TransformPen(pen, (1, 0, 0, -1, x, 0)))
        x += hmtx[g][0] + track * upm
    x -= track * upm
    os2 = f["OS/2"]
    res[key] = {"d": pen.getCommands(), "width": x, "upm": upm,
                "ascent": os2.sCapHeight or os2.sTypoAscender, "xh": os2.sxHeight}
json.dump(res, open(out, "w"))
print({k: (round(v["width"]), v["upm"], v["ascent"], v["xh"]) for k, v in res.items()})
