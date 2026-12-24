import { describe, expect, it } from 'vitest'
import { captureProblems, CAPTURE_VERSION, SNAPSHOT_FILE, SNAPSHOT_VERSION, snapshotProblems } from './snapshot-format.js'

type Json = Record<string, unknown>

/** A snapshot that is one: two nodes, a link between them, a search with a result, a filter and a field's values. */
function snapshot(): Json {
  const time = { created: 1_700_000_000_000, updated: 1_700_000_000_000 }
  return {
    version: SNAPSHOT_VERSION,
    writtenAt: 1_700_000_100_000,
    orgSha256: 'a'.repeat(64),
    resultsSha256: 'a'.repeat(64),
    roots: { home: 'home', library: 'home', calendar: 'home', tags: 'home', pinned: ['page'] },
    days: { '2026-10-20': 'page' },
    tags: { task: { id: 'page' } },
    fields: { f1: { name: 'status', type: 'free', multi: false } },
    siteIcons: { 'example.org': 'data:image/png;base64,AAAA' },
    linkPreviews: { 'https://example.org/notes': { title: 'Notes on gardens', siteName: 'Example' }, 'https://example.org/in': {} },
    nodes: {
      home: {
        title: 'Home',
        ...time,
        kind: 'search',
        rows: [{ id: 'page' }],
        results: ['page'],
        filter: { matched: 1, total: 2, shown: { home: ['page'] } },
        fields: [
          { field: 'f1', values: [] },
          { field: 'key:loose', values: [] },
        ],
      },
      page: {
        title: 'A page',
        ...time,
        task: 'todo',
        runs: [
          { t: 'text', s: 'see ' },
          { t: 'link', s: 'Home', id: 'home' },
        ],
      },
    },
  }
}

/** The problems of the snapshot after `change` made to a copy of it. */
function problemsAfter(change: (s: Json) => void): string[] {
  const s = structuredClone(snapshot())
  change(s)
  return snapshotProblems(s)
}

const node = (s: Json, id: string): Json => {
  const found = (s['nodes'] as Record<string, Json | undefined>)[id]
  if (found === undefined) throw new Error(`no node ${id}`)
  return found
}

describe('a snapshot checked against its format', () => {
  it('is named as the phone looks for it, at the versions the doc gives', () => {
    expect(SNAPSHOT_FILE).toBe('snapshot.json')
    expect(SNAPSHOT_VERSION).toBe(1)
    expect(CAPTURE_VERSION).toBe(1)
  })

  it('has no problem when it is one', () => {
    expect(snapshotProblems(snapshot())).toEqual([])
  })

  it('names what is not an object', () => {
    expect(snapshotProblems(null)).toEqual(['the snapshot is not an object'])
    expect(snapshotProblems([])).toEqual(['the snapshot is not an object'])
    expect(problemsAfter((s) => void (s['nodes'] = 3))).toEqual(['nodes is not an object'])
  })

  it('names a wrong version, time or checksum', () => {
    expect(problemsAfter((s) => void (s['version'] = 2))).toEqual(['version is 2, not 1'])
    expect(problemsAfter((s) => void (s['writtenAt'] = '1'))).toEqual(['writtenAt is not a number'])
    expect(problemsAfter((s) => void (s['orgSha256'] = 1))).toEqual(['orgSha256 is not a string'])
    expect(problemsAfter((s) => void (s['resultsSha256'] = null))).toEqual(['resultsSha256 is not a string'])
  })

  it('names a root, a pin or a day that names no node, and a day that is no date', () => {
    expect(problemsAfter((s) => void ((s['roots'] as Json)['library'] = 'gone'))).toEqual(['roots.library names no node: gone'])
    expect(problemsAfter((s) => void ((s['roots'] as Json)['pinned'] = ['page', 'gone']))).toEqual(['roots.pinned[1] names no node: gone'])
    expect(problemsAfter((s) => void ((s['roots'] as Json)['pinned'] = 'page'))).toEqual(['roots.pinned is not a list'])
    expect(problemsAfter((s) => void (s['roots'] = 'home'))).toEqual(['roots is not an object'])
    expect(problemsAfter((s) => void (s['days'] = { today: 'page' }))).toEqual(['days has a key that is no date: today'])
    expect(problemsAfter((s) => void (s['days'] = { '2026-10-20': 'gone' }))).toEqual(['days.2026-10-20 names no node: gone'])
    expect(problemsAfter((s) => void (s['days'] = []))).toEqual(['days is not an object'])
  })

  it('names a tag with no id, an icon that is no image and a field that is no field', () => {
    expect(problemsAfter((s) => void (s['tags'] = { task: {} }))).toEqual(['tags.task has no id'])
    expect(problemsAfter((s) => void (s['tags'] = 'task'))).toEqual(['tags is not an object'])
    expect(problemsAfter((s) => void (s['siteIcons'] = { 'example.org': 'https://example.org/i.png' }))).toEqual(['siteIcons.example.org is not an image'])
    expect(problemsAfter((s) => void (s['siteIcons'] = 'icon'))).toEqual(['siteIcons is not an object'])
    expect(
      problemsAfter((s) => {
        delete s['siteIcons']
      }),
    ).toEqual([])
    expect(problemsAfter((s) => void (s['fields'] = { f1: { name: 'status', type: 'color', multi: false } }))).toEqual(['fields.f1 is not a field'])
    expect(problemsAfter((s) => void (s['fields'] = { f1: { name: 'status', type: 'free' } }))).toEqual(['fields.f1 is not a field'])
    expect(problemsAfter((s) => void (s['fields'] = 'f1'))).toEqual(['fields is not an object'])
    // A Date value's node carries its value string.
    expect(problemsAfter((s) => void (node(s, 'home')['date'] = '2026-10-08T14:00/2026-10-08T15:30'))).toEqual([])
    expect(problemsAfter((s) => void (node(s, 'home')['date'] = 'Thursday'))).toEqual(['nodes.home.date is not a date value'])
    // A Date field's `dateShow`: optional, and one of three words (docs/plans/date-display.md).
    for (const dateShow of ['day', 'time', 'both', undefined]) {
      expect(problemsAfter((s) => void (s['fields'] = { f1: { name: 'when', type: 'date', multi: false, dateShow } }))).toEqual([])
    }
    expect(problemsAfter((s) => void (s['fields'] = { f1: { name: 'when', type: 'date', multi: false, dateShow: 'hours' } }))).toEqual([
      'fields.f1.dateShow is not day, time or both',
    ])
  })

  it('takes a code block\u2019s language as a language id, and names one that is not (backlog #1781)', () => {
    const language = (codeLanguage: unknown) => problemsAfter((s) => void (node(s, 'page')['codeLanguage'] = codeLanguage))
    expect(language('python')).toEqual([])
    expect(language(3)).toEqual(['nodes.page.codeLanguage is not a language id'])
    expect(language('')).toEqual(['nodes.page.codeLanguage is not a language id'])
    // A snapshot written before the field has none, and is the format still.
    expect(problemsAfter(() => {})).toEqual([])
  })

  it('takes a search node’s sentence, and names one that is no words or not on a search node (backlog #1826)', () => {
    const line = (kind: unknown, searchLine: unknown) =>
      problemsAfter((s) => {
        node(s, 'page')['kind'] = kind
        node(s, 'page')['searchLine'] = searchLine
      })
    expect(line('search', 'Lists the nodes tagged #idea.')).toEqual([])
    expect(line('search', '')).toEqual(["nodes.page.searchLine is not a search node's sentence"])
    expect(line('search', 3)).toEqual(["nodes.page.searchLine is not a search node's sentence"])
    expect(line(undefined, 'Lists the nodes tagged #idea.')).toEqual(["nodes.page.searchLine is not a search node's sentence"])
  })

  it('takes the cards’ pages by web address, each with a title and a site’s name or neither, and names one that is wrong', () => {
    const cards = (linkPreviews: unknown) => problemsAfter((s) => void (s['linkPreviews'] = linkPreviews))
    expect(cards({ 'https://example.org/a': { title: 'A page' }, 'http://example.org/b': { siteName: 'Example' } })).toEqual([])
    expect(cards('cards')).toEqual(['linkPreviews is not an object'])
    expect(cards({ 'example.org/a': { title: 'A page' } })).toEqual(['linkPreviews[example.org/a] is not a web address'])
    expect(cards({ 'https://example.org/a': 'A page' })).toEqual(['linkPreviews[https://example.org/a] is not an object'])
    expect(cards({ 'https://example.org/a': { title: 3, siteName: null } })).toEqual([
      'linkPreviews[https://example.org/a].title is not a string',
      'linkPreviews[https://example.org/a].siteName is not a string',
    ])
    // The picture is a file the Mac shrank into the folder, named by its path there (backlog #1788).
    const picture = '.aleph/link-pictures/0123456789abcdef0123456789abcdef.jpg'
    expect(cards({ 'https://example.org/a': { title: 'A page', picture } })).toEqual([])
    const wrong = (path: unknown) => cards({ 'https://example.org/a': { title: 'A page', picture: path } })
    const notThere = ['linkPreviews[https://example.org/a].picture is not a file in .aleph/link-pictures/']
    expect(wrong(3)).toEqual(['linkPreviews[https://example.org/a].picture is not a string'])
    // An absolute path, one outside the folder, one climbing out of it or into a folder below it, and the folder alone.
    for (const path of [
      '/Users/someone/picture.jpg',
      'assets/picture.jpg',
      '.aleph/snapshot.json',
      '.aleph/link-pictures/../snapshot.json',
      '.aleph/link-pictures/..',
      '.aleph/link-pictures/a/b.jpg',
      '.aleph/link-pictures/a\\b.jpg',
      '.aleph/link-pictures/',
      '../.aleph/link-pictures/a.jpg',
    ])
      expect(wrong(path)).toEqual(notThere)
    // The picture's bytes stay out of the snapshot: a card that carries them is not the format.
    expect(cards({ 'https://example.org/a': { title: 'A page', image: 'data:image/png;base64,AAAA' } })).toEqual([
      'linkPreviews[https://example.org/a] holds image, which a card has not',
    ])
    // A snapshot written before the cards has none, and is the format still.
    expect(
      problemsAfter((s) => {
        delete s['linkPreviews']
      }),
    ).toEqual([])
  })

  it('takes the fields Aleph fills in and a tag’s fields with their Required, and names one that is wrong (backlog #1774)', () => {
    const made = { name: 'Made', type: 'date', multi: false, setBy: 'created' }
    const withFilled = (s: Json) => {
      s['fields'] = { ...(s['fields'] as Json), made }
      s['tags'] = { task: { id: 'page', fields: [{ field: 'made' }, { field: 'f1', required: true }] } }
      Object.assign(node(s, 'page'), { implied: ['task'], hidden: ['made'] })
    }
    expect(problemsAfter(withFilled)).toEqual([])
    const madeAs = (change: Json) => (s: Json) => void (s['fields'] = { ...(s['fields'] as Json), made: { ...made, ...change } })
    for (const setBy of ['edited', 'done']) expect(problemsAfter(madeAs({ setBy }))).toEqual([])
    const wrong = 'fields.made.setBy is not created, edited or done on a Date field'
    expect(problemsAfter(madeAs({ setBy: 'today' }))).toEqual([wrong])
    expect(problemsAfter(madeAs({ type: 'free' }))).toEqual([wrong])
    expect(problemsAfter((s) => void (s['tags'] = { task: { id: 'page', fields: 'f1' } }))).toEqual(['tags.task.fields is not a list'])
    expect(problemsAfter((s) => void (s['tags'] = { task: { id: 'page', fields: [{ field: 'f1', required: 'yes' }] } }))).toEqual([
      "tags.task.fields[0] is not a tag's field",
    ])
    expect(problemsAfter((s) => void (s['tags'] = { task: { id: 'page', fields: [{ field: 'f9' }] } }))).toEqual(['tags.task.fields[0] names no field: f9'])
    expect(problemsAfter((s) => void (node(s, 'page')['implied'] = 'task'))).toEqual(['nodes.page.implied is not a list'])
    expect(problemsAfter((s) => void (node(s, 'page')['hidden'] = [3]))).toEqual(['nodes.page.hidden[0] is not a string'])
  })

  it('takes a holder’s heading and a node’s places, and names one that is wrong (backlog #1801)', () => {
    const withRelations = (s: Json) => {
      node(s, 'home')['fields'] = [{ field: 'f1', values: ['page'], section: 'Parts' }]
      node(s, 'page')['places'] = ['home', 'page']
    }
    expect(problemsAfter(withRelations)).toEqual([])
    const after = (change: (s: Json) => void) =>
      problemsAfter((s) => {
        withRelations(s)
        change(s)
      })
    expect(after((s) => void (node(s, 'home')['fields'] = [{ field: 'f1', values: ['page'], section: '' }]))).toEqual([
      'nodes.home.fields[0].section is not a heading',
    ])
    expect(after((s) => void (node(s, 'home')['fields'] = [{ field: 'f1', values: ['page'], section: 3 }]))).toEqual([
      'nodes.home.fields[0].section is not a heading',
    ])
    // One place is its list's to name, in its rows or its hidden rows (backlog #1819).
    expect(after((s) => void (node(s, 'page')['places'] = ['home']))).toEqual(['nodes.page.places holds one place, which its list names'])
    expect(after((s) => void (node(s, 'page')['places'] = []))).toEqual(['nodes.page.places holds none'])
    expect(after((s) => void (node(s, 'page')['places'] = ['home', 'gone']))).toEqual(['nodes.page.places[1] names no node: gone'])
    expect(after((s) => void (node(s, 'page')['places'] = 'home'))).toEqual(['nodes.page.places is not a list'])
  })

  it('takes a place’s coordinates, and names any that are no latitude and longitude (backlog #1801)', () => {
    expect(problemsAfter((s) => void (node(s, 'page')['coordinates'] = [38.7486, -9.1452]))).toEqual([])
    for (const wrong of [[91, 0], [0, -181], [Number.NaN, 0], ['38', '-9'], [38], 38])
      expect(
        problemsAfter((s) => void (node(s, 'page')['coordinates'] = wrong)),
        String(wrong),
      ).toEqual(['nodes.page.coordinates is not a latitude and a longitude'])
  })

  it('takes the Calendar levels’ tags, a copy’s Template row and the rows a node keeps out, and names one that is wrong (backlog #1586)', () => {
    const withTemplate = (s: Json) => {
      s['calendarTags'] = { day: 'task', month: 'task' }
      Object.assign(node(s, 'page'), { templateSource: 'home', templateDeleted: ['home'] })
    }
    expect(problemsAfter(withTemplate)).toEqual([])
    const after = (change: (s: Json) => void) =>
      problemsAfter((s) => {
        withTemplate(s)
        change(s)
      })
    expect(after((s) => void (s['calendarTags'] = 'task'))).toEqual(['calendarTags is not an object'])
    expect(after((s) => void (s['calendarTags'] = { week: 'task' }))).toEqual(['calendarTags holds week, which is no Calendar level'])
    expect(after((s) => void (s['calendarTags'] = { day: 3 }))).toEqual(["calendarTags.day is not a tag's name"])
    expect(after((s) => void (s['calendarTags'] = { day: 'journal' }))).toEqual(['calendarTags.day names no tag: journal'])
    expect(after((s) => void (node(s, 'page')['templateSource'] = 'gone'))).toEqual(['nodes.page.templateSource names no node: gone'])
    expect(after((s) => void (node(s, 'page')['templateDeleted'] = 'home'))).toEqual(['nodes.page.templateDeleted is not a list'])
    expect(after((s) => void (node(s, 'page')['templateDeleted'] = ['home', 'gone']))).toEqual(['nodes.page.templateDeleted[1] names no node: gone'])
    // A snapshot written before the keys has none of them, and is the format still.
    expect(problemsAfter(() => {})).toEqual([])
  })

  it('takes the rows a view hides from a list, and names one that is wrong (backlog #1586)', () => {
    expect(problemsAfter((s) => void (node(s, 'home')['hiddenRows'] = ['page']))).toEqual([])
    expect(problemsAfter((s) => void (node(s, 'home')['hiddenRows'] = 'page'))).toEqual(['nodes.home.hiddenRows is not a list'])
    expect(problemsAfter((s) => void (node(s, 'home')['hiddenRows'] = ['page', 'gone']))).toEqual(['nodes.home.hiddenRows[1] names no node: gone'])
  })

  it('names a node that is wrong in its title, times, kind or task', () => {
    expect(problemsAfter((s) => void (s['nodes'] = { ...(s['nodes'] as Json), page: 'x' }))).toContain('nodes.page is not an object')
    expect(problemsAfter((s) => void (node(s, 'page')['title'] = 4))).toEqual(['nodes.page.title is not a string'])
    expect(
      problemsAfter((s) => {
        delete node(s, 'page')['updated']
      }),
    ).toEqual(['nodes.page has no times'])
    expect(problemsAfter((s) => void (node(s, 'page')['kind'] = 'chart'))).toEqual(['nodes.page.kind is chart'])
    expect(problemsAfter((s) => void (node(s, 'page')['task'] = 'doing'))).toEqual(['nodes.page.task is doing'])
  })

  it("reads a node's icon and cover as strings, and names one that is not", () => {
    expect(problemsAfter((s) => void Object.assign(node(s, 'page'), { icon: '🧭', cover: 'assets/ridge.jpg' }))).toEqual([])
    expect(problemsAfter((s) => void (node(s, 'page')['icon'] = 1))).toEqual(['nodes.page.icon is not a string'])
    expect(problemsAfter((s) => void (node(s, 'page')['cover'] = { path: 'assets/ridge.jpg' }))).toEqual(['nodes.page.cover is not a string'])
  })

  it('names a run that is no run or links to no node, and a list that is no list', () => {
    expect(problemsAfter((s) => void (node(s, 'page')['runs'] = 'text'))).toEqual(['nodes.page.runs is not a list'])
    expect(problemsAfter((s) => void (node(s, 'page')['runs'] = [{ t: 'bold', s: 'x' }]))).toEqual(['nodes.page.runs[0] is not a run'])
    expect(problemsAfter((s) => void (node(s, 'page')['runs'] = [{ t: 'link', s: 'x', id: 'gone' }]))).toEqual(['nodes.page.runs[0] names no node: gone'])
    expect(problemsAfter((s) => void (node(s, 'home')['rows'] = 'page'))).toEqual(['nodes.home.rows is not a list'])
    expect(problemsAfter((s) => void (node(s, 'home')['rows'] = [{ id: 'gone' }]))).toEqual(['nodes.home.rows[0] names no node: gone'])
    expect(problemsAfter((s) => void (node(s, 'home')['rows'] = ['page']))).toEqual(['nodes.home.rows[0] names no node: undefined'])
    expect(problemsAfter((s) => void (node(s, 'home')['results'] = 'page'))).toEqual(['nodes.home.results is not a list'])
    expect(problemsAfter((s) => void (node(s, 'home')['results'] = ['gone']))).toEqual(['nodes.home.results[0] names no node: gone'])
  })

  it('takes a formula on a text run, with a value, an error or neither, and names one that is wrong (FX5)', () => {
    const runs =
      (formula: unknown, t = 'text') =>
      (s: Json) =>
        void (node(s, 'page')['runs'] = [
          { t: 'text', s: 'We have ' },
          { t, s: '{=Left*2}', formula, ...(t === 'link' ? { id: 'home' } : {}) },
        ])
    expect(problemsAfter(runs({ value: '1 240' }))).toEqual([])
    expect(problemsAfter(runs({ error: { token: '#REF!', words: 'A node this formula reads is gone.' } }))).toEqual([])
    // Still being worked out when the snapshot was written.
    expect(problemsAfter(runs({}))).toEqual([])
    const at = 'nodes.page.runs[1]'
    expect(problemsAfter(runs({ value: '80' }, 'link'))).toEqual([`${at} holds a formula and is no text`])
    expect(problemsAfter(runs({ value: '80' }, 'code'))).toEqual([`${at} holds a formula and is no text`])
    expect(problemsAfter(runs('80'))).toEqual([`${at}.formula is not an object`])
    expect(problemsAfter(runs({ value: 80 }))).toEqual([`${at}.formula.value is not a string`])
    expect(problemsAfter(runs({ error: { token: '#REF!' } }))).toEqual([`${at}.formula.error has no token and words`])
    expect(problemsAfter(runs({ value: '80', error: { token: '#REF!', words: 'x' } }))).toEqual([`${at}.formula has both a value and an error`])
    // The nodes it links to (backlog #1838).
    expect(problemsAfter(runs({ value: '80', links: ['home'] }))).toEqual([])
    expect(problemsAfter(runs({ value: '80', links: 'home' }))).toEqual([`${at}.formula.links is not a list of ids, each once`])
  })

  it('takes a formula’s list, of nodes in results or of values in items, and names one that is wrong (FX6)', () => {
    const listed = (formula: unknown, results?: unknown) => (s: Json) =>
      void Object.assign(node(s, 'page'), { kind: 'formula', formula, ...(results === undefined ? {} : { results }) })
    // A list of nodes, some left out; a list of values; an empty list; a formula from before lists.
    expect(problemsAfter(listed({ name: 'Open', value: 'Home and 3 more', more: 3 }, ['home']))).toEqual([])
    expect(problemsAfter(listed({ value: '5, 4 and 248 more', items: ['5', '4'], more: 248 }))).toEqual([])
    expect(problemsAfter(listed({ value: 'None' }))).toEqual([])
    expect(problemsAfter(listed({ name: 'Rent', value: '800' }))).toEqual([])
    const at = 'nodes.page.formula'
    expect(problemsAfter(listed({ value: '5 and 4', items: [5, 4] }))).toEqual([`${at}.items is not a list of texts`])
    expect(problemsAfter(listed({ value: '5 and 4', items: ['5', '4'], more: -1 }))).toEqual([`${at}.more is not a count above zero`])
    expect(problemsAfter(listed({ value: '5 and 4', items: ['5', '4'], more: '2' }))).toEqual([`${at}.more is not a count above zero`])
    expect(problemsAfter(listed({ error: { token: '#REF!', words: 'x' }, items: ['5'] }))).toEqual([`${at} has both a list and an error`])
    expect(problemsAfter(listed({ value: '5 and 4', items: ['5', '4'] }, ['home']))).toEqual(['nodes.page lists both results and formula.items'])
    expect(problemsAfter(listed({ value: 'Gone' }, ['gone']))).toEqual(['nodes.page.results[0] names no node: gone'])
  })

  it('takes the nodes a formula links to, and names a list that is wrong (backlog #1838)', () => {
    const linking = (links: unknown) => (s: Json) => void Object.assign(node(s, 'page'), { kind: 'formula', formula: { name: 'Yearly', value: '12', links } })
    expect(problemsAfter(linking(['home']))).toEqual([])
    const at = 'nodes.page.formula'
    expect(problemsAfter(linking('home'))).toEqual([`${at}.links is not a list of ids, each once`])
    expect(problemsAfter(linking([1]))).toEqual([`${at}.links is not a list of ids, each once`])
    expect(problemsAfter(linking(['home', 'home']))).toEqual([`${at}.links is not a list of ids, each once`])
  })

  it('names a filter, and the rows it shows, that are wrong', () => {
    expect(problemsAfter((s) => void (node(s, 'home')['filter'] = { matched: 1 }))).toEqual(['nodes.home.filter is not a filter'])
    expect(problemsAfter((s) => void (node(s, 'home')['filter'] = { matched: 1, total: 2, shown: { gone: [] } }))).toEqual([
      'nodes.home.filter.shown names no node: gone',
    ])
    expect(problemsAfter((s) => void (node(s, 'home')['filter'] = { matched: 1, total: 2, shown: { home: 'page' } }))).toEqual([
      'nodes.home.filter.shown[home] is not a list',
    ])
    expect(problemsAfter((s) => void (node(s, 'home')['filter'] = { matched: 1, total: 2, shown: { home: ['gone'] } }))).toEqual([
      'nodes.home.filter.shown[home][0] names no node: gone',
    ])
  })

  it('takes a search node’s view, its fields each one the snapshot lists, and names one that is wrong (backlog #1778)', () => {
    const viewed =
      (view: unknown, id = 'home') =>
      (s: Json) =>
        void (node(s, id)['view'] = view)
    expect(problemsAfter(viewed({ sort: { by: 'field', field: 'f1', desc: true }, group: 'f1', hideDone: true, show: ['f1'], paths: true }))).toEqual([])
    // The sort's field in the trash, and a list that shows none.
    expect(problemsAfter(viewed({ sort: { by: 'field' }, show: [] }))).toEqual([])
    expect(problemsAfter(viewed({ sort: { by: 'created' } }))).toEqual([])
    const at = 'nodes.home.view'
    expect(problemsAfter(viewed('paths'))).toEqual([`${at} is not an object`])
    expect(problemsAfter(viewed({ sort: { by: 'size' } }))).toEqual([`${at}.sort is not a sort`])
    expect(problemsAfter(viewed({ sort: { by: 'text', desc: false } }))).toEqual([`${at}.sort is not a sort`])
    expect(problemsAfter(viewed({ sort: { by: 'field', field: 'f9' } }))).toEqual([`${at}.sort.field names no field: f9`])
    expect(problemsAfter(viewed({ group: 3 }))).toEqual([`${at}.group is not a field's id`])
    expect(problemsAfter(viewed({ show: 'f1' }))).toEqual([`${at}.show is not a list`])
    expect(problemsAfter(viewed({ show: ['f1', 'f9'] }))).toEqual([`${at}.show[1] names no field: f9`])
    expect(problemsAfter(viewed({ paths: 1, hideDone: 'yes' }))).toEqual([`${at}.hideDone is not true`, `${at}.paths is not true`])
  })

  it('takes a plain list’s view as a search’s, under any layout, and names one that is wrong (backlog #1803)', () => {
    const viewed = (view: unknown, layout?: string) => (s: Json) => {
      node(s, 'page')['rows'] = [{ id: 'home' }]
      node(s, 'page')['view'] = view
      if (layout !== undefined) node(s, 'page')['layout'] = layout
    }
    // Grouped by a field, sorted, done tasks hidden, and the same under Cards and Tabs.
    expect(problemsAfter(viewed({ group: 'f1' }))).toEqual([])
    expect(problemsAfter(viewed({ sort: { by: 'text', desc: true } }))).toEqual([])
    expect(problemsAfter(viewed({ hideDone: true }))).toEqual([])
    expect(problemsAfter(viewed({ sort: { by: 'field', field: 'f1' }, group: 'f1', show: ['f1'] }, 'cards'))).toEqual([])
    expect(problemsAfter(viewed({ hideDone: true }, 'tabs'))).toEqual([])
    // A plain list's view is checked as a search's.
    expect(problemsAfter(viewed({ group: 'f9', hideDone: false }))).toEqual([
      'nodes.page.view.group names no field: f9',
      'nodes.page.view.hideDone is not true',
    ])
  })

  it('takes a Cards list’s pictures and fields by the rows it holds, and names what is wrong (backlog #1773)', () => {
    const cards =
      (value: unknown, id = 'home', layout: unknown = 'cards') =>
      (s: Json) => {
        node(s, id)['layout'] = layout
        node(s, id)['cards'] = value
      }
    const at = 'nodes.home.cards'
    // `home` is a search node, so its cards are keyed by its results.
    expect(problemsAfter(cards({ fit: true, pictures: { page: 'images/pear.jpg' }, fields: { page: ['f1', 'key:loose'] } }))).toEqual([])
    expect(problemsAfter(cards({}))).toEqual([])
    // A plain list holds its rows.
    const listed = (value: unknown) => (s: Json) => {
      const page = node(s, 'page')
      page['layout'] = 'cards'
      page['rows'] = [{ id: 'home' }]
      page['cards'] = value
    }
    expect(problemsAfter(listed({ pictures: { home: 'a.png' }, fields: { home: ['f1'] } }))).toEqual([])
    expect(problemsAfter(listed({ pictures: { page: 'a.png' } }))).toEqual([`nodes.page.cards.pictures is no row of the node: page`])
    expect(problemsAfter(cards('fit'))).toEqual([`${at} is not an object`])
    expect(problemsAfter(cards({ fit: false }))).toEqual([`${at}.fit is not true`])
    expect(problemsAfter(cards({ fit: true }, 'home', 'outline'))).toEqual([`${at} is on a node that is not laid out as cards`])
    expect(problemsAfter(cards({ pictures: { page: 'a.png' } }, 'page'))).toEqual(['nodes.page.cards.pictures is no row of the node: page'])
    expect(problemsAfter(cards({ pictures: { page: '' } }))).toEqual([`${at}.pictures[page] is not a path`])
    expect(problemsAfter(cards({ pictures: { page: 3 } }))).toEqual([`${at}.pictures[page] is not a path`])
    expect(problemsAfter(cards({ pictures: 'a.png' }))).toEqual([`${at}.pictures is not an object`])
    expect(problemsAfter(cards({ fields: ['f1'] }))).toEqual([`${at}.fields is not an object`])
    expect(problemsAfter(cards({ fields: { page: 'f1' } }))).toEqual([`${at}.fields[page] is not a list`])
    expect(problemsAfter(cards({ fields: { page: ['f9', 4] } }))).toEqual([
      `${at}.fields[page][0] names no field: f9`,
      `${at}.fields[page][1] is not a field's id`,
    ])
    expect(problemsAfter(cards({ fields: { gone: ['f1'] } }))).toEqual([`${at}.fields is no row of the node: gone`])
  })

  it('names a field’s values that are wrong or name no field, and lets a loose key stand', () => {
    expect(problemsAfter((s) => void (node(s, 'home')['fields'] = 'f1'))).toEqual(['nodes.home.fields is not a list'])
    expect(problemsAfter((s) => void (node(s, 'home')['fields'] = [{ field: 'f1' }]))).toEqual(["nodes.home.fields[0] is not a field's values"])
    expect(problemsAfter((s) => void (node(s, 'home')['fields'] = [{ field: 'f9', values: [] }]))).toEqual(['nodes.home.fields[0] names no field: f9'])
  })
})

describe('a capture checked against its format', () => {
  const capture = {
    version: CAPTURE_VERSION,
    day: '2026-10-20',
    draft: { id: '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e', content: 'milk', note: '', tags: [], task: null, createdAt: 1_700_000_000_000 },
  }

  it('has no problem when it is one', () => {
    expect(captureProblems(capture)).toEqual([])
  })

  it('says what a capture holds when it is not one', () => {
    expect(captureProblems({ ...capture, day: 'today' })[0]).toMatch(/^not a capture: /u)
    expect(captureProblems({ ...capture, version: 2 })[0]).toMatch(/^not a capture: /u)
    expect(captureProblems(null)[0]).toMatch(/^not a capture: /u)
  })
})
