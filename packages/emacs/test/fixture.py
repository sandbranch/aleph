"""An invented workspace, in the shapes Aleph writes."""
import os, datetime, json, base64, hashlib
A = '00000000-0000-0000-0000-0000000000'
def nid(n): return f'aa000000-0000-4000-a000-{n:012d}'
def h(level, title, n=None, *props, note='', plan=''):
    out = '*' * level + ' ' + title + '\n' + plan
    if n is not None or props:
        out += ':PROPERTIES:\n' + (f':ID: {n if isinstance(n, str) else nid(n)}\n' if n is not None else '')
        out += ''.join(p + '\n' for p in props) + ':END:\n'
    return out + note
def top(n, title): return f':PROPERTIES:\n:ID: {n}\n:CREATED: [2026-01-05 Mon 09:00]\n:END:\n#+title: {title}\n'
def link(n, label, kind='id'): return f'[[{kind}:{nid(n)}][{label}]]'
def search(*children): return ':QUERY: ' + json.dumps({'filter': {'kind': 'all', 'children': list(children)}})
OLD = ':CREATED: [2026-01-05 Mon 09:00]'
def marked(text):
    """The text with the line Aleph ends a file it saved with: the git blob id of the rest (#1845)."""
    data = text.encode('utf-8')
    return text + '# Written by Aleph: ' + hashlib.sha1(b'blob %d\0' % len(data) + data).hexdigest() + '\n'
def make(root):
    today = datetime.date.today(); day = lambda d: d.strftime('%Y-%m-%d %A')
    past = datetime.date(2026, 1, 5)
    files = {
     'home.org': top(A + '08', 'Notebook')
        + h(1, 'Talking to ' + link(10, 'Vera Lin') + ' about boats', 1, OLD)
        + h(1, link(11, 'Otto Berg', 'ref'))
        + h(1, 'People', 2, OLD, ':KIND: search', search({'kind': 'tag', 'op': 'has-any', 'tags': ['person']}), ':SORT: text')
        + h(1, 'Meaning', 3, OLD, ':KIND: search', search({'kind': 'meaning', 'text': 'boats'}))
        + h(1, 'Parent row', 4, OLD) + h(2, 'Child row', 5, OLD, note='A note under the child.\n')
        + h(1, 'Lone row', 6, OLD)
        + h(1, 'Errands', 7, OLD, ':ICON: 🚀', ':KIND: search', search({'kind': 'tag', 'op': 'has-any', 'tags': ['errand']})) + h(2, 'Under the search', 8, OLD)
        + h(1, link(14, 'Paint hull')) + h(1, 'Tagged parent', 60, OLD) + h(2, link(13, 'Buy rope')) + h(1, 'Last row', 9, OLD),
     'library/2026-01.org': h(1, 'Vera Lin  :person:', 10, OLD)
        + h(2, 'Properties', None, ':KIND: properties') + h(3, link(30, 'City')) + h(4, 'Porto', 31, OLD)
        + h(1, 'Otto Berg  :sailor:', 11, OLD) + h(1, 'Boat trip  :trip:', 12, OLD)
        + h(2, 'Properties', None, ':KIND: properties') + h(3, link(32, 'Crew')) + h(4, link(10, 'Vera Lin')) + h(4, 'Nina Holt', 33, OLD, ':VALUE_LABEL: skipper [1]\u200b')
        + h(1, 'TODO Buy rope  :errand:', 13, OLD) + h(1, 'DONE Paint hull  :errand:', 14, OLD, plan='CLOSED: [2026-01-06 Tue 10:00]\n'),
     'calendar/2026-01.org': marked(top('00000000-0000-0000-0003-000020260100', '2026-01 January')
        + h(1, day(past), 20) + h(2, 'First day note', 21, OLD) + h(2, '[[file:assets/boat.png]]', 24, OLD)),
     'tags.org': top(A + '04', 'Tags') + h(1, 'person', 40, OLD) + h(1, 'sailor', 41, OLD, ':EXTENDS: person') + h(1, 'trip', 42, OLD) + h(1, 'errand', 43, OLD),
     'properties.org': top(A + '05', 'Properties') + h(1, 'City', 30, OLD) + h(1, 'Crew', 32, OLD, ':PART_OF: t'),
     'favorites.org': top(A + '06', 'Favorites') + h(1, link(12, 'Boat trip')),
     '.aleph/trash.org': h(1, 'Thrown away  :person:', 50, OLD, ':TRASHED: [2026-01-07 Wed 09:00]'),
     '.aleph/settings.json': '{"timeZone":"Europe/Lisbon"}\n',
    }
    name = today.strftime('calendar/%Y-%m.org')
    files[name] = files.get(name, top('00000000-0000-0000-0003-0000' + today.strftime('%Y%m00'), today.strftime('%Y-%m %B'))) \
        + h(1, day(today), 22) + h(2, 'Today note', 23, OLD)
    os.makedirs(os.path.join(root, 'assets'), exist_ok=True)
    open(os.path.join(root, 'assets/boat.png'), 'wb').write(base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='))
    for path, text in files.items():
        path = os.path.join(root, path); os.makedirs(os.path.dirname(path), exist_ok=True)
        open(path, 'w', encoding='utf-8').write(text)
