"""Android TV launcher banner for Aura TV (drawable/banner.png + drawable-xhdpi/banner.png).

The glowing "A" mark is lifted from the adaptive icon foreground (mipmap-xxxhdpi/ic_launcher_foreground.png),
so the banner and the phone icon always share one mark. The name is set in Inter Display, the app's own font,
as "Aura TV" (mixed case, as everywhere else in the app). Needs Pillow and InterDisplay-SemiBold.otf
(pass --font PATH if it is not in a system font folder).

    python tools/make-banner.py [--style white|tint] [--out DIR]
"""
import os, sys, argparse
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")
BG = (12, 15, 24)            # @color/ic_launcher_background, #0c0f18
W, H = 1280, 720             # drawn at 4x mdpi, then scaled down
CYAN, VIOLET = (64, 214, 240), (150, 84, 240)

def find_font(name, given):
    if given:
        return given
    for d in ("/usr/share/fonts", "/usr/local/share/fonts", os.path.expanduser("~/.fonts"),
              os.path.join(os.environ.get("WINDIR", "C:/Windows"), "Fonts"),
              os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft/Windows/Fonts")):
        for base, _, files in os.walk(d):
            if name in files:
                return os.path.join(base, name)
    sys.exit(name + " not found: install Inter (rsms.me/inter) or pass --font")

def mark():
    """The neon mark as an additive light layer (black = nothing) cropped to its glow."""
    fg = Image.open(os.path.join(RES, "mipmap-xxxhdpi", "ic_launcher_foreground.png")).convert("RGB")
    # the foreground sits on a faint lighter plate (up to ~BG+8): lift the floor so only the mark's own light is kept
    light = ImageChops.subtract(fg, Image.new("RGB", fg.size, (BG[0] + 8, BG[1] + 10, BG[2] + 20)))
    light = light.point(lambda v: min(255, int(v * 1.12)))
    box = light.convert("L").point(lambda v: 255 if v > 3 else 0).getbbox()
    return light.crop(box)

def gradient(size, a, b):
    """Top-to-bottom a -> b, the way the mark's own light runs (cyan at the peak, violet at the feet)."""
    g = Image.linear_gradient("L").resize(size)
    return Image.composite(Image.new("RGB", size, b), Image.new("RGB", size, a), g)

def backdrop():
    bg = Image.new("RGB", (W, H), BG)
    # two soft colour pools (violet bottom-left behind the mark, cyan top-right) for a calm, glassy depth
    glow = Image.new("RGB", (W // 4, H // 4), (0, 0, 0))
    d = ImageDraw.Draw(glow)
    d.ellipse((-30, 90, 140, 230), fill=(30, 14, 58))
    d.ellipse((200, -80, 380, 50), fill=(8, 26, 50))
    glow = glow.filter(ImageFilter.GaussianBlur(40)).resize((W, H), Image.BICUBIC)
    return ImageChops.add(bg, glow)

def build(style, font_path):
    img = backdrop()
    m = mark()
    mh = int(H * 0.60)
    m = m.resize((round(m.width * mh / m.height), mh), Image.LANCZOS)
    font = ImageFont.truetype(font_path, 150)
    text = "Aura TV"
    tw = font.getlength(text)
    gap = 36
    total = m.width + gap + tw
    mx = int((W - total) / 2) - 10
    img = ImageChops.add(img, _place(m, (mx, (H - mh) // 2 + 6)))
    # text, optically centred on the cap/x height
    asc, desc = font.getmetrics()
    tx = mx + m.width + gap
    bb = font.getbbox("A")
    ty = (H - (bb[3] - bb[1])) // 2 - bb[1] + 4
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).text((tx, ty), text, font=font, fill=255)
    if style == "tint":
        aura_w = font.getlength("Aura ")
        fill = Image.new("RGB", (W, H), (246, 248, 255))
        top = ty + bb[1]
        tv = gradient((int(tw - aura_w) + 4, bb[3] - bb[1]), CYAN, VIOLET)
        fill.paste(tv, (int(tx + aura_w) - 2, top))
    else:
        fill = Image.new("RGB", (W, H), (246, 248, 255))
    # a soft halo under the letters so they sit in the same light as the mark
    halo = mask.resize((W // 4, H // 4)).filter(ImageFilter.GaussianBlur(6)).resize((W, H), Image.BICUBIC)
    img = ImageChops.add(img, Image.composite(Image.new("RGB", (W, H), (22, 26, 48)), Image.new("RGB", (W, H)), halo))
    img = Image.composite(fill, img, mask)
    return img

def _place(layer, xy):
    canvas = Image.new("RGB", (W, H), (0, 0, 0))
    canvas.paste(layer, xy)
    return canvas

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--style", default="white", choices=("white", "tint"))
    ap.add_argument("--font")
    ap.add_argument("--out", default=RES)
    a = ap.parse_args()
    big = build(a.style, find_font("InterDisplay-SemiBold.otf", a.font))
    for folder, size in (("drawable", (320, 180)), ("drawable-xhdpi", (640, 360))):
        os.makedirs(os.path.join(a.out, folder), exist_ok=True)
        big.resize(size, Image.LANCZOS).save(os.path.join(a.out, folder, "banner.png"))
    print("banner written to", a.out)
