// A version of History arrives whole (backlog #1831,
// docs/plans/history-first-frame.md): the real providers and hooks over an
// invented service whose answers depend on the version the call was made in.
// Every commit React makes is read: the page before a switch or the page
// after it, never an empty one and never two versions at once.
//
// Without React's `act`, which holds commits back and would hide the fault.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Profiler, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { present } from '@aleph/shared'
import { blockRow } from '../../test-support/block-rows.js'
import { useBlock } from '../hooks/useBlock.js'
import { useChildren } from '../hooks/useChildren.js'
import { windowOfWhole } from '../lib/held-list.js'
import { historyScope, setHistoryScope } from '../lib/history-scope.js'
import { DataVersionProvider } from './DataVersion.js'
import { HistoryProvider, useHistory, useHistoryMark } from './HistoryContext.js'

const world = vi.hoisted(() => ({
  view: { type: 'block', blockId: 'page' },
  listeners: new Set<() => void>(),
  /** Each list read, as `version:list`. */
  reads: [] as string[],
  /** What was on screen as History was closed in the main process. */
  closedOver: [] as string[],
  /** The rows each version marks changed. */
  changed: new Map<string, string[]>(),
  /** A node's versions, newest first, where they aren't `page`'s two. */
  versionsOf: new Map<string, string[]>(),
  /** A read held back until the case lets it go, by name. */
  held: new Map<string, Promise<void>>(),
  /** The nodes whose list of versions can't be read. */
  unreadable: new Set<string>(),
  /** The nodes whose list of versions was asked for. */
  asked: [] as string[],
  /** Each Restore, as `version:node`. */
  restored: [] as string[],
  restoreFails: false,
  screen: (): string => '',
}))

/** Each version's page: its title, and each list's rows. `today` is the live one. */
const VERSIONS: Record<string, { title: string; lists: Record<string, string[]> }> = {
  today: { title: 'Today title', lists: { home: ['page'], page: ['a', 'b'], a: ['a1 today'], other: ['o today'] } },
  // `other`'s own, newer than any of `page`'s.
  v3: { title: 'Later title', lists: { home: ['page'], page: ['a', 'c'], a: ['a1 newest'], other: ['o later'] } },
  v2: { title: 'Newest title', lists: { home: ['page'], page: ['a', 'c'], a: ['a1 newest'], other: ['o newest'] } },
  v1: { title: 'Oldest title', lists: { home: ['page'], page: ['a'], a: ['a1 oldest'], other: ['o oldest'] } },
}

const version = (at: string | null) => present(VERSIONS[at ?? 'today'])
const later = <T,>(value: T) =>
  new Promise<T>((resolve) =>
    setTimeout(() => {
      resolve(value)
    }, 5),
  )

function show(blockId: string): void {
  if (world.view.blockId === blockId) return
  world.view = { type: 'block', blockId }
  world.listeners.forEach((fn) => {
    fn()
  })
}

vi.mock('./NavigationContext.js', () => ({
  useNavigationContext: () => ({
    view: useSyncExternalStore(
      (fn) => {
        world.listeners.add(fn)
        return () => world.listeners.delete(fn)
      },
      () => world.view,
    ),
    readJump: (blockId: string) =>
      later(() => {
        show(blockId)
      }),
    navigateToSection: () => {},
  }),
}))
vi.mock('./SidePaneContext.js', () => ({ useSidePaneInfo: () => NO_SIDE }))
const NO_SIDE = vi.hoisted(() => ({}))

vi.mock('../services/local-data-service.js', () => {
  const service = {
    getBlock: (id: string) => {
      const at = historyScope()
      const title = id === 'page' ? version(at).title : id === 'other' ? 'Other' : 'Home'
      return later({ id, content: title, kind: null })
    },
    getBlockProperties: () => later([]),
    getSearchQuery: () => later(null),
    readChildrenWindows: async (reads: Array<{ parentId: string; at: { index: number }; count: number }>) => {
      const at = historyScope()
      await world.held.get(`rows:${at ?? 'today'}`)
      return later(
        reads.map((r) => {
          world.reads.push(`${at ?? 'today'}:${r.parentId}`)
          const rows = (version(at).lists[r.parentId] ?? []).map((id) => blockRow(id, { parentId: r.parentId }))
          return windowOfWhole(rows, { at: r.at, count: r.count })
        }),
      )
    },
    historyVersions: async (blockId: string) => {
      world.asked.push(blockId)
      await world.held.get(`list:${blockId}`)
      if (world.unreadable.has(blockId)) throw new Error('unreadable')
      return later((world.versionsOf.get(blockId) ?? ['v2', 'v1']).map((commit) => ({ commit, at: Number(commit.slice(1)) })))
    },
    historyOpen: (commit: string) => later({ scope: commit, exists: true, marks: { added: [], changed: world.changed.get(commit) ?? [], removed: [] } }),
    historyClose: () => {
      world.closedOver.push(world.screen())
      return later(undefined)
    },
    restoreVersion: (at: string, blockId: string) => {
      world.restored.push(`${at}:${blockId}`)
      return world.restoreFails ? Promise.reject(new Error('refused')) : later({ blocks: [] })
    },
  }
  return { localDataService: service, rawLocalDataService: service }
})

/** A row, its own rows shown when it is the open one, and `*` when the version in view marks it. */
function Row({ id }: { id: string }) {
  const { items } = useChildren(id, id === 'a')
  const mark = useHistoryMark(null, id)
  return (
    <>
      [{id}
      {mark === null ? '' : '*'}
      {items.map((r) => `:${r.block.id}`).join('')}]
    </>
  )
}

function Page({ blockId }: { blockId: string }) {
  const { block } = useBlock(blockId)
  const { items } = useChildren(blockId)
  return (
    <>
      {block?.content ?? ''}|
      {items.map((r) => (
        <Row key={r.block.id} id={r.block.id} />
      ))}
    </>
  )
}

let history: ReturnType<typeof useHistory>

/** The main view as `App` draws it: mounted again with each version. */
function Main() {
  history = useHistory()
  const scope = history.state?.opened?.scope ?? 'today'
  const view = useSyncExternalStore(
    (fn) => {
      world.listeners.add(fn)
      return () => world.listeners.delete(fn)
    },
    () => world.view,
  )
  return <Page key={scope} blockId={view.blockId} />
}

const HOME = 'Home|[page]'
const TODAY = 'Today title|[a:a1 today][b]'
const NEWEST = 'Newest title|[a:a1 newest][c]'
const OLDEST = 'Oldest title|[a:a1 oldest]'

let root: Root
let host: HTMLElement
const commits: string[] = []

const settle = () => new Promise((r) => setTimeout(r, 40))

/** Holds back the read named `name` until the function returned is called. */
function hold(name: string): () => void {
  let release = () => {}
  world.held.set(
    name,
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  return () => {
    world.held.delete(name)
    release()
  }
}

/** A link in the page in view, to `blockId`, its page drawn. */
async function follow(blockId: string): Promise<void> {
  show(blockId)
  await settle()
}

/** What the bar's Older and Newer call, from the list the bar shows as they are pressed. */
const older = () => history.show(present(history.state).index + 1)
const newer = () => history.show(present(history.state).index - 1)

/** The bar's list, as its node and the version in view. */
const bar = () => {
  const s = present(history.state)
  return `${s.node}:${s.versions[s.index]?.commit ?? ''}`
}

/** The pages React committed while `gesture` ran, each once, and the lists read. */
async function during(gesture: () => Promise<void>): Promise<string[]> {
  commits.length = 0
  commits.push(world.screen())
  world.reads.length = 0
  await gesture()
  await settle()
  return commits.filter((c, i) => c !== commits[i - 1])
}

const readOnce = () => {
  expect(world.reads).toEqual([...new Set(world.reads)])
}

async function mount(view: string, expected: string): Promise<void> {
  world.view = { type: 'block', blockId: view }
  host = document.body.appendChild(document.createElement('div'))
  world.screen = () => host.textContent
  root = createRoot(host)
  root.render(
    <Profiler
      id="page"
      onRender={() => {
        commits.push(world.screen())
      }}
    >
      <DataVersionProvider>
        <HistoryProvider>
          <Main />
        </HistoryProvider>
      </DataVersionProvider>
    </Profiler>,
  )
  await vi.waitFor(() => {
    expect(host.textContent).toBe(expected)
  })
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  world.closedOver.length = 0
  world.changed.clear()
  world.versionsOf.clear()
  world.versionsOf.set('other', ['v3', 'v2', 'v1'])
  world.held.clear()
  world.unreadable.clear()
  world.asked.length = 0
  world.restored.length = 0
  world.restoreFails = false
})

afterEach(() => {
  root.unmount()
  host.remove()
  setHistoryScope(null)
  vi.unstubAllGlobals()
})

describe('a switch of the version in view', () => {
  it('opens, steps and closes from one whole page to the next, each list read once', async () => {
    await mount('page', TODAY)

    expect(await during(() => history.openHistory('page'))).toEqual([TODAY, NEWEST])
    readOnce()
    expect(await during(() => history.show(1))).toEqual([NEWEST, OLDEST])
    readOnce()
    expect(await during(() => history.show(0))).toEqual([OLDEST, NEWEST])
    readOnce()
    expect(world.closedOver).toEqual([])
    expect(await during(() => history.close())).toEqual([NEWEST, TODAY])
    readOnce()
    // The main process lets the version go once the page no longer reads it.
    expect(world.closedOver).toEqual([TODAY])
  })

  it('restores from one whole page to the next', async () => {
    await mount('page', TODAY)
    await history.openHistory('page')
    await settle()

    expect(await during(() => history.restore())).toEqual([NEWEST, TODAY])
    readOnce()
  })

  it('steps Older pressed before the first version has landed from that version', async () => {
    await mount('home', HOME)

    const pages = await during(async () => {
      const opening = history.openHistory('page')
      // The bar is up, over the page as it was, and its Older is pressed.
      await vi.waitFor(() => {
        expect(history.state?.versions).toHaveLength(2)
      })
      await history.show(1)
      await opening
    })
    expect(pages).toEqual([HOME, NEWEST, OLDEST])
  })

  // The reload toast's "Show what changed" (backlog #1906).
  it('opens History over a version in view from that version to the next, each with its own marks', async () => {
    world.changed.set('v2', ['c', 'page']).set('v1', ['a'])
    await mount('page', TODAY)
    await history.openHistory('page')
    await settle()

    const newest = 'Newest title|[a:a1 newest][c*]'
    const oldest = 'Oldest title|[a*:a1 oldest]'
    expect(await during(() => history.openHistory('page', () => 1))).toEqual([newest, oldest])
    readOnce()
    // Another node's, from this past page.
    expect(await during(() => history.openHistory('home'))).toEqual([oldest, 'Home|[page*]'])
    readOnce()
  })

  it('opens a row’s history from another page straight to the version', async () => {
    await mount('home', HOME)

    expect(await during(() => history.openHistory('page'))).toEqual([HOME, NEWEST])
    readOnce()
  })
})

// A link in a past page opens its node at the same version, and the bar takes
// that node's list, which takes a read (backlog #2091).
describe('a link in a past page, its list still being read', () => {
  const OTHER = 'Other|[o newest]'
  const OTHER_OLDEST = 'Other|[o oldest]'

  async function openPage(): Promise<void> {
    await mount('page', TODAY)
    await history.openHistory('page')
    await settle()
  }

  it('steps Older pressed before the list lands in the page that is open', async () => {
    await openPage()
    const release = hold('list:other')
    await follow('other')
    expect(host.textContent).toBe(OTHER)

    const step = older()
    await settle()
    release()
    await step
    await settle()
    expect(host.textContent).toBe(OTHER_OLDEST)
    expect(bar()).toBe('other:v1')
  })

  it('steps Newer pressed before the list lands in the page that is open', async () => {
    await openPage()
    await older()
    await settle()
    const release = hold('list:other')
    await follow('other')

    const step = newer()
    await settle()
    release()
    await step
    await settle()
    expect(host.textContent).toBe(OTHER)
    expect(bar()).toBe('other:v2')
  })

  it('keeps the list of a link followed while a step is being read', async () => {
    await openPage()
    const release = hold('rows:v1')
    const step = older()
    await settle()
    await follow('other')
    release()
    await step
    await settle()
    expect(host.textContent).toBe(OTHER_OLDEST)
    expect(bar()).toBe('other:v1')

    await newer()
    await settle()
    expect(host.textContent).toBe(OTHER)
    expect(bar()).toBe('other:v2')
  })

  it('steps the page of the last link followed', async () => {
    await openPage()
    const release = hold('list:other')
    await follow('other')
    const step = older()
    await follow('home')
    release()
    await step
    await settle()
    expect(host.textContent).toBe('Home|[page]')
    expect(bar()).toBe('home:v1')
  })

  it('closes without waiting for the list', async () => {
    await openPage()
    const release = hold('list:other')
    await follow('other')

    await history.close()
    await settle()
    expect(host.textContent).toBe('Other|[o today]')
    expect(history.state).toBeNull()

    release()
    await settle()
    expect(history.state).toBeNull()
  })

  it('restores the page that is open without waiting for the list', async () => {
    await openPage()
    const release = hold('list:other')
    await follow('other')

    await history.restore()
    await settle()
    expect(world.restored).toEqual(['v2:other'])
    expect(host.textContent).toBe('Other|[o today]')
    release()
  })

  it('still takes the list after a Restore that fails', async () => {
    await openPage()
    world.restoreFails = true
    const release = hold('list:other')
    await follow('other')

    const restoring = history.restore().catch((e: unknown) => e)
    await settle()
    release()
    expect(await restoring).toEqual(new Error('refused'))
    await settle()
    expect(bar()).toBe('other:v2')
  })

  it('closes on the page that is open after an Older that waits for the list', async () => {
    await openPage()
    const release = hold('list:other')
    await follow('other')

    const step = older()
    const closing = history.close()
    await settle()
    release()
    await Promise.all([step, closing])
    await settle()
    expect(host.textContent).toBe('Other|[o today]')
    expect(history.state).toBeNull()
  })

  it.each([
    ['can’t be read', () => world.unreadable.add('other')],
    ['is empty', () => world.versionsOf.set('other', [])],
  ])('keeps the list it had, and the next press runs, where the link’s %s', async (_, spoil) => {
    await openPage()
    spoil()
    await follow('other')
    expect(world.asked).toContain('other')
    expect(bar()).toBe('page:v2')

    await older()
    await settle()
    expect(bar()).toBe('page:v1')
  })
})
