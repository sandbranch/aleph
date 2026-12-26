// The graph as the canvas draws it (docs/plans/graph-canvas.md). The view
// exposes its scene on `.graph-view` as `__graph()`, the way the outliner
// exposes `__rows`: the camera, each node's world and screen position and
// state, each edge's. The graph specs read it in place of the SVG they
// used to query. It answers a promise: the view holds the graph by slot and
// reads each node's id and label for it (EA14d, part 3); `__graphNow()`
// answers at once with the ids the last read found.

import { expect, type Page } from '@playwright/test'
import type { GraphSnapshot } from '../src/lib/graph-snapshot.js'

export type { GraphSnapshot }
export type GraphNodeSnapshot = GraphSnapshot['nodes'][number]
export type GraphEdgeSnapshot = GraphSnapshot['edges'][number]

/** The scene now. Throws before the graph is built: wait with `waitForGraph`. */
export function graphScene(page: Page): Promise<GraphSnapshot> {
  return page.evaluate(async () => {
    const view = document.querySelector('.graph-view') as (HTMLElement & { __graph?: () => Promise<unknown> }) | null
    if (!view?.__graph) throw new Error('the graph is not built')
    return await view.__graph()
  }) as Promise<GraphSnapshot>
}

/** Waits for the graph to be built with at least one node, and returns the scene. */
export async function waitForGraph(page: Page): Promise<GraphSnapshot> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const view = document.querySelector('.graph-view') as (HTMLElement & { __graphNow?: () => { nodes: unknown[] } }) | null
          return view?.__graphNow ? view.__graphNow().nodes.length : 0
        }),
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0)
  return graphScene(page)
}

/**
 * Waits for the layout to come to rest: no movement under way, and two reads
 * apart agree. The reads alone could agree while a run's last steps barely
 * moved the nodes, before its finish spread them again (#2066).
 */
export async function waitForSettled(page: Page): Promise<GraphSnapshot> {
  let last = await waitForGraph(page)
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(400)
    const next = await graphScene(page)
    const moved = next.nodes.some((n, j) => {
      const was = last.nodes[j]
      return was === undefined || Math.hypot(n.x - was.x, n.y - was.y) > 0.5
    })
    last = next
    if (!moved && !next.settling) return next
  }
  return last
}

/** One node of the scene, by id. */
export async function graphNode(page: Page, id: string): Promise<GraphNodeSnapshot> {
  const node = (await graphScene(page)).nodes.find((n) => n.id === id)
  if (!node) throw new Error(`no graph node ${id}`)
  return node
}

/** Every node's world position, by id. */
export async function worldPositions(page: Page): Promise<Record<string, [number, number]>> {
  const out: Record<string, [number, number]> = {}
  for (const n of (await graphScene(page)).nodes) out[n.id] = [n.x, n.y]
  return out
}

/** The camera: the zoom and the translation. */
export async function graphCamera(page: Page): Promise<{ k: number; x: number; y: number }> {
  return (await graphScene(page)).camera
}

/** Zooms in with Ctrl+wheel at the pointer until the camera reaches `k`. */
export async function zoomTo(page: Page, k: number): Promise<void> {
  await page.keyboard.down('Control')
  for (let i = 0; i < 60; i++) {
    if ((await graphCamera(page)).k >= k) break
    await page.mouse.wheel(0, -50)
  }
  await page.keyboard.up('Control')
  await page.waitForTimeout(300)
}
