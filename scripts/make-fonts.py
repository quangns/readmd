"""Sinh font web gộp (1 file woff2 cho mỗi độ đậm) vào assets/fonts/.

Trước đây mỗi độ đậm bị chia 3 file subset (latin, latin-ext, vietnamese) nên chữ tiếng Việt
kéo về 3 file/độ đậm. Script này lấy font gốc từ Google Fonts, cắt theo hợp của 3 subset đó
và lưu 1 file duy nhất. Chỉ cần chạy lại khi muốn đổi font / thêm độ đậm:

    pip install fonttools brotli
    python3 scripts/make-fonts.py
"""
import io
import pathlib
import urllib.request

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / 'assets' / 'fonts'
GF = 'https://raw.githubusercontent.com/google/fonts/main/ofl/'

# Hợp unicode-range của 3 subset latin, latin-ext, vietnamese (theo @fontsource)
UNICODES = (
    'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,'
    'U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD,'
    'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0300-0301,U+0303-0304,'
    'U+0308-0309,U+0323,U+0329,U+1D00-1DBF,U+1E00-1EFF,U+2020,U+20A0-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'
)

# (file đích, file nguồn trên Google Fonts, độ đậm nếu là variable font)
FONTS = [
    ('be-vietnam-pro-400-normal.woff2', 'bevietnampro/BeVietnamPro-Regular.ttf', None),
    ('be-vietnam-pro-400-italic.woff2', 'bevietnampro/BeVietnamPro-Italic.ttf', None),
    ('be-vietnam-pro-500-normal.woff2', 'bevietnampro/BeVietnamPro-Medium.ttf', None),
    ('be-vietnam-pro-600-normal.woff2', 'bevietnampro/BeVietnamPro-SemiBold.ttf', None),
    ('be-vietnam-pro-700-normal.woff2', 'bevietnampro/BeVietnamPro-Bold.ttf', None),
    ('jetbrains-mono-400-normal.woff2', 'jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf', 400),
    ('jetbrains-mono-600-normal.woff2', 'jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf', 600),
]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    cache = {}
    for dest, src, wght in FONTS:
        if src not in cache:
            with urllib.request.urlopen(GF + src) as r:
                cache[src] = r.read()
        font = TTFont(io.BytesIO(cache[src]))
        if wght is not None:
            font = instancer.instantiateVariableFont(font, {'wght': wght})
        opts = subset.Options()
        opts.flavor = 'woff2'
        opts.name_IDs = ['*']
        opts.notdef_outline = True
        sub = subset.Subsetter(opts)
        sub.populate(unicodes=subset.parse_unicodes(UNICODES))
        sub.subset(font)
        font.flavor = 'woff2'
        font.save(OUT / dest)
        print(dest, (OUT / dest).stat().st_size)


if __name__ == '__main__':
    main()
