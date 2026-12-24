# The tag icon as a glyph of a font for the phone (the backlog's item on the
# tag icon, your answer of 2026-11-15): a row draws its text and its tag
# chips as one attributed string, which keeps the chips wrapping with the
# text, and an attributed string holds a glyph where it can't hold an image
# on the chip's ground. The glyph is the desktop's (`TagIcon` in
# `packages/desktop/src/components/BulletShape.tsx`: Fluent's tag, MIT,
# drawn in a 10-unit square), set as the desktop's chip sets it: one em of
# the chip's text (12 px in a 12 px caption), in a box 13/12 em wide with
# the ink centred, a 2 px gap after it, and its ink centred on the middle
# of a lowercase letter, half Geist's x-height (`e2e/tag-name.spec.ts`
# holds the desktop's within 0.75 px). Its line is Geist's, so a chip's
# line keeps its height.
#
# A second glyph, blank, is the chip's padding on each side, the desktop's
# 6 px at its 12 px caption (`.block-tag--readonly`, backlog #1777). It is
# no space: a line never breaks beside it, and the line doesn't hang it past
# the column's edge as it hangs a trailing no-break space.
#
# A third glyph is the space (U+0020), 4/12 em wide: the desktop leaves 4 px
# between two chips, and between a row's text and its first chip
# (`.block-tags-inline`, outliner.css), at the chip's 12 px caption. The
# chips' separator is a space set in this font, so a line still breaks
# there and drops it at the line's edge (backlog #1786).
#
# Run once with fontTools (`pip install fonttools`), from anywhere:
#   python3 tag-glyph-font.py <out.ttf>
# The font: family "Aleph Tag", the tag at U+E000, the padding at U+E001,
# the 4 px space at U+0020.

import sys

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path

# The desktop's TagIcon, viewBox "2.75 3.25 10 10".
PATH = (
    "M10.071 4a2 2 0 0 1 2 2v2.121a2 2 0 0 1-.586 1.414L8.95 12.071a2 2 0 0 1-2.828 0"
    "L3.999 9.949a2 2 0 0 1 0-2.828l2.537-2.535A2 2 0 0 1 7.95 4z"
    "M7.851 5.005a1 1 0 0 0-.608.288L4.707 7.828a1 1 0 0 0 0 1.414l2.122 2.122.075.068"
    "a1 1 0 0 0 1.263 0l.076-.068 2.535-2.536a1 1 0 0 0 .293-.707V6a1 1 0 0 0-1-1H7.95z"
    "M9.25 6a.75.75 0 1 1 0 1.5a.75.75 0 0 1 0-1.5"
)
VIEW_X, VIEW_Y, VIEW = 2.75, 3.25, 10.0

UPM = 1000
# Geist's line (Geist-Variable.ttf): the chip's line keeps its height.
ASCENT, DESCENT, X_HEIGHT, CAP_HEIGHT = 1005, -295, 530, 710
# The desktop's chip: the icon one em at 12 px, its box 13 px, a 2 px gap.
BOX = round(UPM * 13 / 12)
GAP = round(UPM * 2 / 12)
CODEPOINT = 0xE000
# The chip's padding: 6 px at 12 px.
PAD = round(UPM * 6 / 12)
PAD_CODEPOINT = 0xE001
# The gap between chips: 4 px at 12 px.
SPACE = round(UPM * 4 / 12)


def drawn(pen, dx=0.0, dy=0.0):
    """The icon into `pen`, one viewBox to one em, y up, moved by (dx, dy)."""
    s = UPM / VIEW
    parse_path(PATH, TransformPen(pen, (s, 0, 0, -s, -VIEW_X * s + dx, VIEW_Y * s + dy)))


def main(out: str) -> None:
    bounds = BoundsPen(None)
    drawn(bounds)
    x0, y0, x1, y1 = bounds.bounds
    # The ink centred in the box, and on the middle of a lowercase letter.
    dx = (BOX - (x1 - x0)) / 2 - x0
    dy = X_HEIGHT / 2 - (y0 + y1) / 2
    recorded = RecordingPen()
    drawn(recorded, dx, dy)
    tt = TTGlyphPen(None)
    recorded.replay(Cu2QuPen(tt, max_err=1.0, reverse_direction=True))
    tag = tt.glyph()
    notdef = TTGlyphPen(None).glyph()

    fb = FontBuilder(UPM, isTTF=True)
    pad = TTGlyphPen(None).glyph()
    fb.setupGlyphOrder([".notdef", "space", "tag", "pad"])
    fb.setupCharacterMap({0x20: "space", CODEPOINT: "tag", PAD_CODEPOINT: "pad"})
    fb.setupGlyf({".notdef": notdef, "space": TTGlyphPen(None).glyph(), "tag": tag, "pad": pad})
    tag.recalcBounds(fb.font["glyf"])
    fb.setupHorizontalMetrics({".notdef": (UPM // 2, 0), "space": (SPACE, 0), "tag": (BOX + GAP, tag.xMin), "pad": (PAD, 0)})
    fb.setupHorizontalHeader(ascent=ASCENT, descent=DESCENT)
    fb.setupNameTable({"familyName": "Aleph Tag", "styleName": "Regular", "psName": "AlephTag-Regular",
                       "copyright": "The tag icon from Fluent UI System Icons, MIT License, Copyright (c) 2020 Microsoft Corporation"})
    fb.setupOS2(sTypoAscender=ASCENT, sTypoDescender=DESCENT, sTypoLineGap=0, usWinAscent=ASCENT, usWinDescent=-DESCENT,
                sxHeight=X_HEIGHT, sCapHeight=CAP_HEIGHT, fsType=0)
    fb.setupPost()
    fb.save(out)
    print(f"{out}: ink {round(x1 - x0)}x{round(y1 - y0)} units, advance {BOX + GAP}, centre at {X_HEIGHT / 2}, padding {PAD}, space {SPACE}")


if __name__ == "__main__":
    main(sys.argv[1])
