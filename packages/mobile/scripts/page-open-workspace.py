#!/usr/bin/env python3
"""Writes an invented workspace of 100,000 nodes for the phone's page-open probe (backlog #1818).

The snapshot is `RelationsMeasure.swift`'s, written as the Mac writes `.aleph/snapshot.json`: 1,000 pages under the
Library, each with 97 rows, 365 Calendar days from the first of this year, 12 tags, and notes to make up the rest.
One row in five links to a page, 5,000 of them to `p0`, which 5,000 more rows name as a field's value: `p0` is the
heavy page, and `p998` a plain page of 98 rows. With `--today-rows`, today's day holds 20 rows, some tagged and some
linking, so Today draws rows before a page opens, as it does in a workspace in use.

    python3 page-open-workspace.py <folder> [--today-rows]

Then launch a build made with `SWIFT_ACTIVE_COMPILATION_CONDITIONS=ALEPH_PROBE` with
`-AlephFolder <folder> -AlephProbeOpen p998,p0 -AlephProbeRuns 10` (`PageOpenProbe.swift`).
"""
import datetime
import json
import os
import sys

words = ["river", "lantern", "orchard", "copper", "meadow", "harbour", "violet", "granite", "willow", "ember",
         "falcon", "pebble", "tundra", "cinder", "saffron", "quarry", "marble", "thistle", "glacier", "juniper"]


def node(title, created, runs=None, tags=None, fields=None, rows=None, made_at=None):
    n = {"title": title, "created": created, "updated": created + 1}
    if runs:
        n["runs"] = runs
    if tags:
        n["tags"] = tags
    if fields:
        n["fields"] = fields
    if rows is not None:
        n["rows"] = rows
    if made_at:
        n["madeAt"] = made_at
    return n


def page_title(p):
    return words[0] if p == 0 else f"Page {words[p % 20]} {p}"


def snapshot(today_rows):
    nodes = {}
    tag_names = [f"topic{i}" for i in range(12)]
    tags = {}
    for i, name in enumerate(tag_names):
        tag = {"id": f"t{i}"}
        if i > 0 and i % 4 == 0:
            tag["extends"] = [tag_names[i - 1]]
        tags[name] = tag
        nodes[f"t{i}"] = node(name, i)
    nodes["tagsroot"] = node("Tags", 0, rows=[{"id": f"t{i}"} for i in range(12)])

    today = datetime.date.today()
    start = datetime.date(today.year, 1, 1)
    days, day_rows = {}, []
    for d in range(365):
        key = (start + datetime.timedelta(days=d)).isoformat()
        days[key] = f"d{d}"
        day_rows.append({"id": f"d{d}"})
        nodes[f"d{d}"] = node(key, d)
    nodes["cal"] = node("Calendar", 0, rows=day_rows)

    fields = {
        "f-part": {"name": "Part of", "type": "free", "multi": True},
        "f-author": {"name": "Author", "type": "free", "multi": True},
        "f-due": {"name": "Due", "type": "date", "multi": False},
    }
    for key, field in fields.items():
        nodes[key] = node(field["name"], 0)

    pages, rows_per_page, heavy = 1000, 97, "p0"
    row, named, cloned, page_rows = 0, 0, [], {}
    for p in range(pages):
        rows = []
        for _ in range(rows_per_page):
            rid = f"r{row}"
            text = f"{words[row % 20]} {words[(row // 20) % 20]} {words[(row // 400) % 20]} {row}"
            runs = values = None
            if row % 5 == 0:
                target = heavy if row < 25000 else f"p{(row // 5) % pages}"
                runs = [{"t": "text", "s": text + " see "}, {"t": "link", "s": f"page {target}", "id": target}]
            elif named < 5000 and row % 5 == 1:
                named += 1
                values = [{"field": "f-part" if named % 2 == 0 else "f-author", "values": [heavy]}]
            elif row % 100 == 2:
                values = [{"field": "f-due", "values": [f"d{(row // 100) % 365}"]}]
            nodes[rid] = node(text, 1000 + row, runs=runs, tags=[tag_names[row % 12]] if row % 10 == 3 else None,
                              fields=values, made_at=f"p{p}" if row % 10 == 7 else None)
            rows.append({"id": rid})
            if row % 194 == 0 and len(cloned) < 500:
                cloned.append(rid)
            row += 1
        page_rows[f"p{p}"] = rows
    for i, rid in enumerate(cloned):
        page_rows[f"p{(i * 2 + 1) % pages}"].append({"id": rid, "clone": True})
    nodes["lib"] = node("Library", 0, rows=[{"id": f"p{p}"} for p in range(pages)])
    nodes["home"] = node("Home", 0, rows=[{"id": "lib"}, {"id": "cal"}])

    # Notes fill what the rest leaves to 100,000: on today's day, the first 20 when asked, then on the pages.
    extra = 0
    on_today = []
    while len(nodes) + pages < 100000:
        xid = f"x{extra}"
        n = node(f"{words[extra % 20]} note {extra}", 200000 + extra)
        if today_rows and extra < 20:
            if extra % 3 == 0:
                n["tags"] = [tag_names[extra % 12]]
            if extra % 4 == 1:
                n["runs"] = [{"t": "text", "s": n["title"] + " see "}, {"t": "link", "s": "page p5", "id": "p5"}]
            on_today.append({"id": xid})
        else:
            page_rows[f"p{extra % pages}"].append({"id": xid})
        nodes[xid] = n
        extra += 1
    for p in range(pages):
        nodes[f"p{p}"] = node(page_title(p), 500 + p, rows=page_rows[f"p{p}"])
    day = days.get(today.isoformat())
    if on_today and day:
        nodes[day]["rows"] = on_today

    return {
        "version": 1, "writtenAt": 1798000000000, "orgSha256": "", "resultsSha256": "",
        "roots": {"home": "home", "library": "lib", "calendar": "cal", "tags": "tagsroot", "pinned": ["p0", "p998"]},
        "days": days, "tags": tags, "fields": fields, "nodes": nodes,
    }


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    folder = sys.argv[1]
    s = snapshot("--today-rows" in sys.argv[2:])
    os.makedirs(os.path.join(folder, ".aleph"), exist_ok=True)
    # A folder holding home.org is a workspace.
    open(os.path.join(folder, "home.org"), "a").close()
    with open(os.path.join(folder, ".aleph", "snapshot.json"), "w") as f:
        json.dump(s, f)
    print(f"{len(s['nodes'])} nodes; p998 has {len(s['nodes']['p998']['rows'])} rows")


if __name__ == "__main__":
    main()
