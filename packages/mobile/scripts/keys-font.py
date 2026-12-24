# The Mac's modifier keys in code, for the phone (backlog #1821): Geist Mono,
# the code face, has no ⌃ ⌘ ⌥, and the system's stand-ins draw them at about
# two thirds of a letter's height. The desktop takes them from a 3 KB subset
# of JetBrains Mono, 'Aleph Keys' (packages/desktop/src/styles/tokens.css and
# fonts/jetbrains-mono-keys.woff2, backlog #597), whose drawings stand near a
# capital's height at the code face's column, 0.6 em. This turns that same
# file into a TrueType font iOS registers: family "Aleph Keys", PostScript
# name AlephKeys-Regular, its glyphs and advances as they are. Its line is
# Geist Mono's (ascent 1005, descent 295 in 1000), so a line holding a key
# keeps its height. JetBrains Mono is OFL 1.1 with no Reserved Font Name; the
# new name keeps its trademark off a font it didn't make, and its copyright
# line and the licence (`Fonts/JetBrainsMono-OFL.txt`) stay.
#
# Run once with fontTools and brotli (`pip install fonttools brotli`):
#   python3 keys-font.py <jetbrains-mono-keys.woff2> <Fonts dir>

import os
import sys

from fontTools.ttLib import TTFont

FAMILY = 'Aleph Keys'
PS = 'AlephKeys-Regular'
ASCENT, DESCENT = 1005, 295


def convert(source: str, out_dir: str) -> None:
    font = TTFont(source)
    font.flavor = None
    names = font['name']
    for nid in (1, 2, 3, 4, 6, 16, 17, 21, 22, 25):
        names.removeNames(nameID=nid)
    for nid, value in [(1, FAMILY), (2, 'Regular'), (3, f'1.000;{PS}'), (4, f'{FAMILY} Regular'), (6, PS)]:
        names.setName(value, nid, 3, 1, 0x409)
        names.setName(value, nid, 1, 0, 0)
    hhea, os2 = font['hhea'], font['OS/2']
    hhea.ascent, hhea.descent, hhea.lineGap = ASCENT, -DESCENT, 0
    os2.sTypoAscender, os2.sTypoDescender, os2.sTypoLineGap = ASCENT, -DESCENT, 0
    os2.usWinAscent, os2.usWinDescent = ASCENT, DESCENT
    font.save(os.path.join(out_dir, 'AlephKeys.ttf'))


if __name__ == '__main__':
    convert(sys.argv[1], sys.argv[2])
