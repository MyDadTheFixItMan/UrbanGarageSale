"""Makes the iPhone app icon and launch screen from the 2026 logo.

Run from the repo root (needs Python with Pillow):
    python ios-app/resources/make_icons.py "Screen shots & logo/Logo Urban Garage Sales 2026 (original).png" ios-app/resources/out
then copy out/AppIcon-512@2x.png to ios-app/ios/App/App/Assets.xcassets/AppIcon.appiconset/ and
out/splash-2732x2732.png over the three files in .../Splash.imageset/.

The icon is the U mark on solid white with no transparency (the App Store refuses transparent
icons; iPhones round the corners themselves).
"""
import os
import sys
from PIL import Image
src = Image.open(sys.argv[1]).convert('RGB')
out = sys.argv[2]
os.makedirs(out, exist_ok=True)
px = src.load()
xs = []; ys = []
for y in range(260, 650):
    for x in range(100, 470):
        r, g, b = px[x, y]
        if max(r, g, b) - min(r, g, b) > 40:
            xs.append(x); ys.append(y)
box = (min(xs) - 6, min(ys) - 6, max(xs) + 7, max(ys) + 7)
print('U mark box', box)
mark = src.crop(box)
# The source's background is an off-white card. Turn it pure white so it sits on a white icon.
mp = mark.load()
for y in range(mark.height):
    for x in range(mark.width):
        r, g, b = mp[x, y]
        if min(r, g, b) >= 236 and max(r, g, b) - min(r, g, b) < 12:
            mp[x, y] = (255, 255, 255)
def compose(size, mark_frac):
    canvas = Image.new('RGB', (size, size), (255, 255, 255))
    h = int(size * mark_frac)
    w = int(mark.width * h / mark.height)
    m = mark.resize((w, h), Image.LANCZOS)
    canvas.paste(m, ((size - w) // 2, (size - h) // 2))
    return canvas
compose(1024, 0.62).save(out + '/AppIcon-512@2x.png')
# Splash: the mark small in the middle of a large white square (Capacitor's 2732 splash).
compose(2732, 0.16).save(out + '/splash-2732x2732.png')
