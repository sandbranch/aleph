import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ContextType, ReactNode } from 'react'
import { AnimatePresence, motion, PresenceContext } from 'motion/react'
import { MOTION, tween } from '../lib/motion.js'
import { RevealGateProvider, useRevealGate } from '../contexts/RevealGate.js'

interface CollapsibleBodyProps {
  open: boolean
  className: string
  children: ReactNode
  /**
   * Clip at rest as well, as a row's children always have. Without it the
   * body clips only while it grows or shrinks, so a hover background pulled
   * past its edge (the References breadcrumbs') still shows once it's open.
   */
  clipAlways?: boolean
  /**
   * Shut, the body stays mounted, its height and opacity at 0 and inert, so
   * what it holds keeps its state: Pinned's rows, whose halos came in late
   * when they mounted again (10f8ebc7).
   */
  keepMounted?: boolean
  /**
   * Mounted open, it grows in as an opening body does, once what it reveals
   * has loaded: for a panel that mounts as it opens, a link's portal.
   */
  enters?: boolean
  /**
   * How long it grows and shrinks, in seconds, the same both ways: `base`
   * unless its host names another of the set. A row's children take `slow`
   * (#1237).
   */
  duration?: number
  /**
   * What its host still reads for it, such as a row's own rows: an opening
   * body waits for it as for what it holds (`RevealGate`, backlog #1523).
   */
  waiting?: boolean | undefined
}

// What a disclosure opens: a row's children, the Properties and Search
// panels, a References subsection. It grows and shrinks on a tween, and
// what sits below moves with it in the normal flow, pushed. Opened or closed
// in one frame, it left the rows below to travel on their own springs past
// the headers that had jumped with it (measured 2026-09-29: the References
// heading moved 124 px in one frame, its rows over 230 ms).
//
// Mounted with its host, it appears at full size (`initial={false}`): only
// `open` animates. Opening, it grows once what it reveals has loaded
// (`RevealGate`), so the grow measures the whole of it.
export function CollapsibleBody({ open, className, children, clipAlways = false, keepMounted = false, enters = false, duration = MOTION.base, waiting = false }: CollapsibleBodyProps) {
  // A body that mounts after this has rendered once is opening, and starts
  // clipped at zero height; one mounted with its host starts at rest.
  const rendered = useRef(false)
  useEffect(() => { rendered.current = true }, [])
  if (keepMounted) return <KeptBody open={open} className={className} clipAlways={clipAlways} duration={duration}>{children}</KeptBody>
  return (
    <AnimatePresence initial={false}>
      {open && (
        <Body key="body" className={className} clipAlways={clipAlways} opening={enters || rendered.current} duration={duration} waiting={waiting}>
          {children}
        </Body>
      )}
    </AnimatePresence>
  )
}

// The clip that can't scroll. A body clipped with `overflow: hidden` is a
// scroll container: a right-click that focused a row inside it while it grew
// scrolled the body to show the row (28.5 px, measured 2026-10-05), the rows
// jumped, and the scroll closed the menu the right-click had just opened.
// `clip` cuts the same edge and never scrolls; `flow-root` keeps the block
// formatting context `hidden` gave, so margins inside don't collapse through.
const CLIP = { overflow: 'clip', display: 'flow-root' } as const

// Its own component, so the clip is state of the body: AnimatePresence keeps
// a leaving body mounted and still renders its state, where a prop from the
// parent no longer reaches it. motion's `transitionEnd` never lifted the clip
// after a grow (measured: still `hidden` with the height back at `auto`).
function Body({ className, clipAlways, opening, duration, waiting, children }: {
  className: string
  clipAlways: boolean
  opening: boolean
  duration: number
  waiting: boolean
  children: ReactNode
}) {
  const [moving, setMoving] = useState(opening)
  const { ready, gate } = useRevealGate(opening, waiting)
  const present = useStaysPresent()
  return (
    <motion.div
      className={className}
      initial={{ height: 0, opacity: 0 }}
      animate={ready ? { height: 'auto', opacity: 1 } : { height: 0, opacity: 0 }}
      exit={{ height: 0, opacity: 0 }}
      transition={tween(duration)}
      style={clipAlways || moving ? CLIP : {}}
      onAnimationStart={() => { setMoving(true) }}
      onAnimationComplete={() => { setMoving(false) }}
    >
      <PresenceContext.Provider value={present}>
        <RevealGateProvider value={gate}>{children}</RevealGateProvider>
      </PresenceContext.Provider>
    </motion.div>
  )
}

// A body that stays mounted shut (`keepMounted`): the same tween, from the
// height it has. What it holds is mounted already, so nothing gates the grow.
function KeptBody({ open, className, clipAlways, duration, children }: {
  open: boolean
  className: string
  clipAlways: boolean
  duration: number
  children: ReactNode
}) {
  const [moving, setMoving] = useState(false)
  // Shut and done shrinking: hidden, so nothing in it reads as on screen or
  // takes the pointer. Opening shows it at once.
  const [shutAtRest, setShutAtRest] = useState(!open)
  useEffect(() => {
    if (open) setShutAtRest(false)
  }, [open])
  const ref = useRef<HTMLDivElement>(null)
  // Shut, out of the focus order and the accessibility tree.
  useEffect(() => {
    ref.current?.toggleAttribute('inert', !open)
  }, [open])
  const style = clipAlways || moving || !open ? CLIP : {}
  return (
    <motion.div
      ref={ref}
      className={className}
      initial={false}
      animate={open ? { height: 'auto', opacity: 1 } : { height: 0, opacity: 0 }}
      transition={tween(duration)}
      style={!open && shutAtRest ? { ...style, visibility: 'hidden' } : style}
      aria-hidden={open ? undefined : true}
      onAnimationStart={() => { setMoving(true) }}
      onAnimationComplete={() => {
        setMoving(false)
        if (!open) setShutAtRest(true)
      }}
    >
      {children}
    </motion.div>
  )
}

// What the body's content is told of its presence: present, with nothing to
// wait for. AnimatePresence keeps a leaving body until every motion element
// inside it with a layout or an exit says it's done, and a row's `layoutId`
// hands that to the row it shares the id with: a clone's rows are its
// source's, so with both open, a clone collapsed waited on a twin that never
// leaves. Its body stayed mounted at zero height, its rows still in the
// outline, and Cmd+Opt+← stopped at it every press (2026-10-17). The body
// leaves when its own tween ends. `initial` is passed on, so rows that mount
// with a body at rest still skip their entrance.
function useStaysPresent(): ContextType<typeof PresenceContext> {
  const outer = useContext(PresenceContext)
  const id = outer?.id
  const initial = outer?.initial
  const custom: unknown = outer?.custom
  return useMemo(
    () => (id === undefined ? null : { id, ...(initial === undefined ? {} : { initial }), custom, isPresent: true, register: () => noop }),
    [id, initial, custom],
  )
}

function noop(): void { /* a handler that deliberately does nothing */ }
