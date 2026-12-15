"""Draws the toolbar icon (a play-frame with a record dot) at every size the
manifest lists. Colours mirror extension/kit/tokens.js (surface, text, rec)."""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

SURFACE = (21, 23, 28, 255)
TEXT = (233, 235, 239, 255)
REC = (229, 72, 77, 255)

def icon(size: int) -> Image.Image:
    s = size * 8
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = s * 0.06
    d.rounded_rectangle([pad, pad, s - pad, s - pad], radius=s * 0.22, fill=SURFACE)
    # play triangle
    cx, cy = s * 0.44, s * 0.5
    h = s * 0.42
    d.polygon([(cx - h * 0.38, cy - h / 2), (cx - h * 0.38, cy + h / 2), (cx + h * 0.5, cy)], fill=TEXT)
    # record dot, bottom right
    r = s * 0.15
    ox, oy = s * 0.73, s * 0.73
    d.ellipse([ox - r, oy - r, ox + r, oy + r], fill=REC, outline=SURFACE, width=int(s * 0.03))
    return img.resize((size, size), Image.LANCZOS)

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
for n in (16, 32, 48, 128):
    icon(n).save(out / f"{n}.png")
print("icons written to", out)
