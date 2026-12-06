"""Builds assets/fonts/InstrumentSans-*.ttf: the latin and latin-ext subsets of @fontsource/instrument-sans merged
into one font per weight, so names in Polish, Czech, Romanian, Turkish... print on documents. pdfkit has no glyph
fallback, so the PDF needs one font that covers them. Run from apps/api: python3 scripts/build-fonts.py
(needs fontTools). The fonts are under the SIL Open Font License, copied next to them as OFL.txt."""
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

SRC = "node_modules/@fontsource/instrument-sans/files"
for weight, name in [(400, "Regular"), (600, "SemiBold"), (700, "Bold")]:
    parts = []
    for subset in ["latin", "latin-ext"]:
        font = TTFont(f"{SRC}/instrument-sans-{subset}-{weight}-normal.woff")
        font.flavor = None
        path = f"/tmp/instrument-sans-{subset}-{weight}.ttf"
        font.save(path)
        parts.append(path)
    Merger().merge(parts).save(f"assets/fonts/InstrumentSans-{name}.ttf")
