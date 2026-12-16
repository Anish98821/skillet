"""Build the README banners (docs/banner.svg, docs/banner-dark.svg) and docs/icon.svg.

The wordmark and tagline are outlined paths, so the banner needs no web font.
Make outlines.json with outline.py first (needs fonttools and the Bricolage Grotesque TTF).

usage: python banner.py outlines.json
"""
import json, re, sys, shutil
from pathlib import Path

here = Path(__file__).parent
docs = here.parent.parent / "docs"
o = json.load(open(sys.argv[1]))

icon_svg = (here / "export" / "skillet-icon.svg").read_text()
inner = re.sub(r"^<svg[^>]*>|</svg>\s*$", "", icon_svg.strip())

W, H = 1000, 300
ICON = 208
IX, IY = 40, (H - ICON) / 2
TX = IX + ICON + 44
WORD_S, TAG_S = 0.19, 0.036
WORD_BASE = IY + 139
TAG_BASE = WORD_BASE + 62

def banner(ink, sub, tile_edge):
    edge = f'<rect x="{IX+.5}" y="{IY+.5}" width="{ICON-1}" height="{ICON-1}" rx="{29*ICON/128-.5:.2f}" fill="none" stroke="{tile_edge}"/>' if tile_edge else ""
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="skillet">
<g transform="translate({IX} {IY}) scale({ICON/128})">{inner}</g>{edge}
<path transform="translate({TX} {WORD_BASE}) scale({WORD_S})" fill="{ink}" d="{o['word']['d']}"/>
<path transform="translate({TX+3} {TAG_BASE}) scale({TAG_S})" fill="{sub}" d="{o['tag']['d']}"/>
</svg>
"""

(docs / "banner.svg").write_text(banner("#16181D", "#5B616E", "#E3E5EA"))
(docs / "banner-dark.svg").write_text(banner("#F4F5F7", "#9AA1AE", None))
shutil.copy(here / "export" / "skillet-icon.svg", docs / "icon.svg")
shutil.copy(here / "export" / "skillet-icon-32.png", docs / "favicon.png")
shutil.copy(here / "export" / "skillet-icon-180.png", docs / "apple-touch-icon.png")
print("wrote", [p.name for p in docs.glob("*.svg")])
