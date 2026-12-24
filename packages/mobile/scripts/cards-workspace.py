"""Builds an invented workspace for checking Cards on the phone in the simulator: four cards of each kind, a Fit
search, and a list of 300 cards on 12-megapixel JPEGs.

Usage: python3 cards-workspace.py <shared/fixtures/snapshot.json> <new folder>
Then: xcrun simctl launch <udid> com.aleph.mobile -AlephFolder <folder> -AlephRoute <id printed>"""
import json, os, shutil, struct, subprocess, sys
fixture, ws = sys.argv[1], sys.argv[2]
shutil.rmtree(ws, ignore_errors=True)
os.makedirs(os.path.join(ws, ".aleph")); os.makedirs(os.path.join(ws, "assets"))
def bmp(path, w, h, at):
    row = (w*3+3) & ~3; data = bytearray()
    for y in range(h-1, -1, -1):
        line = bytearray()
        for x in range(w):
            r, g, b = at(x, y); line += bytes((b, g, r))
        data += line + b"\0"*(row-w*3)
    open(path, "wb").write(b"BM"+struct.pack("<IHHI", 54+len(data), 0, 0, 54)+struct.pack("<IiiHHIIiiII", 40, w, h, 1, 24, 0, len(data), 2835, 2835, 0, 0)+data)
def picture(name, w, h, base, fmt, big=None):
    def at(x, y):
        if abs(x-w//2) < max(2, w//200) or abs(y-h//2) < max(2, h//200): return (255,255,255)
        if x < w//20 or x > w-w//20 or y < h//20 or y > h-h//20: return (30,30,40)
        t = (x+y)/(w+h); return tuple(int(c*(0.55+0.45*t)) for c in base)
    tmp = os.path.join(ws, "assets", name+".bmp"); bmp(tmp, w, h, at)
    out = os.path.join(ws, "assets", name)
    cmd = ["sips", "-s", "format", fmt]
    if big: cmd += ["-z", str(big[1]), str(big[0])]
    subprocess.run(cmd+[tmp, "--out", out], check=True, capture_output=True); os.remove(tmp)
picture("cover-a.jpg", 1600, 1200, (120,190,90), "jpeg")
picture("cover-b.jpg", 1200, 1600, (90,150,210), "jpeg")
picture("field-a.png", 1600, 900, (210,150,80), "png")
picture("field-b.jpg", 1000, 1000, (200,110,160), "jpeg")
bigs = []
for i, base in enumerate([(120,190,90),(90,150,210),(210,150,80)]):
    p = f"big{i}.jpg"; picture(p, 400, 300, base, "jpeg", big=(4000,3000)); bigs.append(p)
d = json.load(open(fixture)); T = 1790766000000; nodes = d["nodes"]
def nid(n): return f"f6000000-0000-4000-a000-{n:012d}"
def node(title, **r):
    n = {"title": title, "created": T, "updated": T}; n.update(r); return n
RATING = "01a15854-6c8a-7be2-ac01-7de1192d19c1"
d["tags"]["garden"] = {"id": nid(900), "color": "green"}; nodes[nid(900)] = node("garden")
# Kinds list: 20 cards
kinds = nid(1); rows = []; pics = {}; flds = {}
def card(n, title, **r):
    nodes[nid(n)] = node(title, **r); rows.append({"id": nid(n)}); return nid(n)
for i, t in enumerate(["Pear tree in spring", "Greenhouse door", "Bean trellis plan", "Herb spiral"]):
    c = card(10+i, "Cover: "+t); pics[c] = "assets/cover-a.jpg" if i % 2 == 0 else "assets/cover-b.jpg"
for i, t in enumerate(["Wheelbarrow repairs", "Rain barrel", "Cold frame", "Tool shed shelves"]):
    c = card(20+i, "Field: "+t, fields=[{"field": RATING, "values": [str(i+2)]}]); pics[c] = "assets/field-a.png" if i % 2 == 0 else "assets/field-b.jpg"; flds[c] = [RATING]
for i, t in enumerate(["Water the seedlings", "Order compost", "Prune the apple", "Mend the fence"]):
    card(30+i, t, task="done" if i == 1 else "todo", tags=["garden"])
for i, t in enumerate(["Beds along the south wall", "Paths and edging", "Compost corner", "Pond margins"]):
    sub = [{"id": nid(100+i*2)}, {"id": nid(101+i*2)}]
    nodes[nid(100+i*2)] = node("First step for "+t.lower()); nodes[nid(101+i*2)] = node("Second step for "+t.lower())
    c = card(40+i, "Rows: "+t, rows=sub); pics[c] = "assets/cover-a.jpg"
for i, t in enumerate(["A card with only words", "Notes for the shed", "Seed swap list", "Autumn jobs"]):
    card(50+i, "Bare: "+t)
nodes[kinds] = node("Kinds of card", layout="cards", rows=rows, cards={"pictures": pics, "fields": flds})
# Fit search
rs = [nid(10), nid(20), nid(50), nid(30)]
nodes[nid(2)] = node("Fit search", kind="search", layout="cards", results=rs, cards={"fit": True, "pictures": {nid(10): "assets/cover-a.jpg", nid(20): "assets/field-a.png"}})
nodes[nid(4)] = node("Kinds, second look", layout="cards", rows=[{"id": nid(20)}, {"id": nid(40)}, {"id": nid(32)}], cards={"pictures": pics, "fields": flds})
# 300 cards
big = nid(3); brow = []; bp = {}
for i in range(300):
    shutil.copy(os.path.join(ws, "assets", bigs[i % 3]), os.path.join(ws, "assets", f"p{i:03d}.jpg"))
    c = nid(1000+i); nodes[c] = node(f"Photograph {i+1:03d} from the long walk"); brow.append({"id": c}); bp[c] = f"assets/p{i:03d}.jpg"
nodes[big] = node("Three hundred cards", layout="cards", rows=brow, cards={"pictures": bp})
nodes[d["roots"]["home"]]["rows"] = [{"id": kinds}, {"id": nid(2)}, {"id": big}] + nodes[d["roots"]["home"]]["rows"]
json.dump(d, open(os.path.join(ws, ".aleph", "snapshot.json"), "w"))
print("kinds", kinds, "fit", nid(2), "second", nid(4), "big", big)
