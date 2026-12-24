"""Measures a phone screenshot of a Cards page from its pixels (3x), as the Mac's e2e/ink.ts does.

Usage: python3 cards-pixels.py <screenshot.png> band <x> <y0> <y1>       vertical runs of ink at column x
       python3 cards-pixels.py <screenshot.png> row <y0> <y1>            glyph boxes (x range, y range, centre) in a title line
A bullet or a task box passes when its centre is within 2 px (0.75 pt at 3x) of the first capital's centre in `row`.
A band passes when its height in `band` is its card's outer width times 9/16, within 3 px (1 pt), and it starts at the card's top."""
import sys
import zlib, struct
def read(path):
    b = open(path, 'rb').read(); i = 8; idat = b''; 
    while i < len(b):
        n, t = struct.unpack('>I4s', b[i:i+8]); d = b[i+8:i+8+n]; i += 12+n
        if t == b'IHDR': w, h, bd, ct = struct.unpack('>IIBB', d[:10])
        elif t == b'IDAT': idat += d
    bpp = {2:3, 6:4}[ct]; raw = zlib.decompress(idat); stride = w*bpp; rows = []; prev = bytearray(stride); p = 0
    for y in range(h):
        f = raw[p]; line = bytearray(raw[p+1:p+1+stride]); p += 1+stride
        for x in range(stride):
            a = line[x-bpp] if x >= bpp else 0; up = prev[x]; c = prev[x-bpp] if x >= bpp else 0
            if f == 1: line[x] = (line[x]+a) & 255
            elif f == 2: line[x] = (line[x]+up) & 255
            elif f == 3: line[x] = (line[x]+(a+up)//2) & 255
            elif f == 4:
                pa, pb, pc = abs(up-c), abs(a-c), abs(a+up-2*c)
                pr = a if pa <= pb and pa <= pc else (up if pb <= pc else c)
                line[x] = (line[x]+pr) & 255
        rows.append(line); prev = line
    return w, h, bpp, rows
def px(img, x, y):
    w, h, bpp, rows = img; r = rows[y]; return r[x*bpp], r[x*bpp+1], r[x*bpp+2]
def dist(a, b): return abs(a[0]-b[0])+abs(a[1]-b[1])+abs(a[2]-b[2])


def ink_runs(img, x, y0, y1, bg, th=60):
    out = []; inr = False
    for y in range(y0, y1):
        d = dist(px(img, x, y), bg) > th
        if d and not inr: s = y; inr = True
        if not d and inr: out.append((s, y - 1)); inr = False
    return out

def glyphs(img, y0, y1, bg, th=60):
    groups = []; cur = []
    for x in range(66, img[0] - 66):
        ys = [y for y in range(y0, y1) if dist(px(img, x, y), bg) > th]
        if ys: cur.append((x, min(ys), max(ys)))
        elif cur: groups.append(cur); cur = []
    return groups

if __name__ == '__main__':
    img = read(sys.argv[1]); W = img[0]
    if sys.argv[2] == 'band':
        x, y0, y1 = map(int, sys.argv[3:6]); print(ink_runs(img, x, y0, y1, px(img, 5, 5)))
    else:
        y0, y1 = int(sys.argv[3]), int(sys.argv[4])
        for g in glyphs(img, y0, y1, px(img, W - 200, y0))[:6]:
            lo, hi = min(c[1] for c in g), max(c[2] for c in g)
            print('x %d-%d y %d-%d centre y %.1f' % (g[0][0], g[-1][0], lo, hi, (lo + hi) / 2))
