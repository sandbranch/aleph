import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useGraphData } from '../hooks/useGraphData.js'
import type { GraphShape } from '../lib/held-graph.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { useGraphCalls } from '../hooks/useGraphCalls.js'
import { useGraphLineFilter } from '../hooks/useGraphLineFilter.js'
import { useGraphFind } from '../hooks/useGraphFind.js'
import { useGraphPointerCards } from '../hooks/useGraphPointerCards.js'
import { useGraphSettings, useGraphSettingsApplied } from '../hooks/useGraphSettings.js'
import { useLocalGraph, useLocalShape } from '../hooks/useLocalGraph.js'
import { useShowInGraph } from '../hooks/useShowInGraph.js'
import { useTagColors } from '../hooks/useTagColors.js'
import type { LocalWhy } from '../lib/graph-local.js'
import { seedPlaces, type MapScene, type ShownScene } from '../lib/graph-seeds.js'
import { GraphNodePreview } from './GraphNodePreview.js'
import { GraphControls } from './graph-view/GraphControls.js'
import { GraphTooltip } from './graph-view/GraphTooltip.js'
import { LayingOutBadge, type SetLayingOut } from './graph-view/LayingOutBadge.js'
import { createRun, type GraphRun } from './graph-view/run.js'
import { installCamera } from './graph-view/camera.js'
import { installDrag } from './graph-view/drag.js'
import { installFrames } from './graph-view/frames.js'
import { installFocus } from './graph-view/focus.js'
import { installHover } from './graph-view/hover.js'
import { installLabels } from './graph-view/labels.js'
import { installLineMarks } from './graph-view/line-marks.js'
import { installLayoutLocal } from './graph-view/layout-local.js'
import { installLayoutWhole } from './graph-view/layout-whole.js'
import { installSnapshot } from './graph-view/snapshot.js'
import { BackdropMirror } from './BackdropMirror.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import '../styles/graph.css'
import { EmptyState } from './EmptyState.js'

// The graph is drawn on two canvases (docs/plans/graph-canvas.md;
// docs/plans/ea14-the-graph-at-a-million.md, EA14c). The build effect keeps
// the layout, the drag, the zoom, the hover timing and the click rules,
// and fills a scene (lib/graph-scene.ts) that the GPU's layer
// (lib/graph-gl.ts) and the canvas above it (`paintOverlay`,
// lib/graph-canvas.ts) draw through the camera, a frame at a time, only
// when something changed: a tick, a camera move, a hover, a fade, a switch.
// The semantic zoom (lib/graph-labels.ts) stretches the space between nodes
// while a node's size and its label's follow their own, slower curves, and
// each label fades in at the zoom from which it has room.

interface GraphViewProps {
  // When set, the build effect centres the matching node and selects it
  // (entered via the outliner's "Show in graph", offered only for a node
  // the graph draws: a block's id, or a tag's node, `tag:<name>`, for a
  // tag's own block). Treated as a one-shot: applied once per value, then
  // user pan/zoom or a search supersedes it.
  focusBlockId?: string | null
  /**
   * False while the view is kept mounted but another section is open
   * (App.tsx keeps the graph after its first visit, so returning shows the
   * scene as it was left). A data change that arrives while hidden defers
   * its rebuild to the next show, so a write in the outliner never pays the
   * graph's build.
   */
  shown?: boolean
}

export function GraphView({ focusBlockId = null, shown = true }: GraphViewProps = {}) {
  const { data, names, lines, loading, error } = useGraphData(shown)
  const shownRef = useRef(shown)
  shownRef.current = shown
  // Bumped when a deferred rebuild is due; the build effect depends on it.
  const [buildTick, setBuildTick] = useState(0)
  const needsBuildRef = useRef(false)
  // Hidden, the scene rests; shown, it goes on (the build effect's `rest`).
  // A rebuild due at this show makes a scene of its own instead. At the
  // commit that hides the view, before the next frame: at 25,000 blocks a
  // tick of the layout holds the window a second and a half, and an effect
  // after the paint let another start.
  const restRef = useRef<((rest: boolean) => void) | null>(null)
  useLayoutEffect(() => {
    if (!shown) restRef.current?.(true)
    else if (!needsBuildRef.current) restRef.current?.(false)
  }, [shown])
  useEffect(() => {
    if (shown && needsBuildRef.current) {
      needsBuildRef.current = false
      setBuildTick(t => t + 1)
    }
  }, [shown])
  const { jumpToBlock, navigateToTag } = useNavigationContext()
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const glCanvasRef = useRef<HTMLCanvasElement>(null)
  // Imperative hook the build effect populates so the panel can call
  // "Zoom to fit" without forcing the whole effect to re-run.
  const fitToViewportRef = useRef<(() => void) | null>(null)
  // Imperative APIs exported by the build effect: apply focus highlight +
  // neighborhood zoom; apply search highlight + fit-to-matches. Set inside
  // the build effect, called from outer effects keyed on the relevant state.
  // A node is its index in the shape (EA14d, part 3), -1 for none.
  const applyFocusRef = useRef<((i: number) => void) | null>(null)
  const applySearchRef = useRef<((matches: Set<number>, searching: boolean) => void) | null>(null)
  // Applies the switches to the scene and places the labels again: a
  // hidden node makes no room and takes none.
  const applySwitchesRef = useRef<(() => void) | null>(null)
  // Resolves the tag colours into the scene's paints again (a colour
  // picked while the graph is open).
  const applyTintsRef = useRef<(() => void) | null>(null)
  const { byName: tagColors } = useTagColors()
  // The latest map, for the build effect: it tints what it makes without
  // depending on the map, which would rebuild the scene on a colour
  // change.
  const tagColorsRef = useRef(tagColors)
  useEffect(() => {
    tagColorsRef.current = tagColors
  }, [tagColors])
  const { tooltip, setTooltip, tooltipElRef, moveTooltip, preview, setPreview, enterPreview, leavePreview, schedulePreviewHide, showPreview } = useGraphPointerCards()
  // Opening a node from the graph is a jump: the node where it lives, with
  // no path (docs/plans/library-out-of-paths.md, §1). A value with no place
  // of its own opens under the block that holds it.
  const openBlock = useCallback((id: string) => {
    void jumpToBlock(id, 'graph-node')
  }, [jumpToBlock])
  // Why the next local graph is built (`LocalWhy`): a write's, unless a gesture says otherwise.
  const localWhyRef = useRef<LocalWhy>('keep')
  // The picture a scene leaves as the next is built, faded out over `quick`
  // or `slow`: what leaves the picture fades rather than vanishing. A local
  // graph always leaves one, at `quick` unless a gesture asks otherwise.
  const pictureRef = useRef<'quick' | 'slow' | null>(null)
  // When the last picture has faded: a local graph's travel starts then.
  const pictureEndsRef = useRef(0)
  const pictureCanvasRef = useRef<HTMLCanvasElement>(null)
  const mirrorRef = useRef<HTMLCanvasElement>(null)
  // The places of the scene built last, by slot, as they stand: where a
  // local graph's nodes start.
  const lastSceneRef = useRef<ShownScene | null>(null)
  // Whether the scene showing is a local graph's.
  const sceneLocalRef = useRef(false)
  // The map's last scene: its shape, its places as they stand, and which of
  // them are saved, for the map's return on the same shape.
  const mapSceneRef = useRef<MapScene | null>(null)
  // The selected node's slot in the scene showing, null for none (the build effect's).
  const selectionRef = useRef<(() => number | null) | null>(null)
  // The last focus: selected on the map as the local graph leaves, and centred if off screen.
  const returnToRef = useRef<number | null>(null)
  const settings = useGraphSettings({ sceneLocalRef, localWhyRef, pictureRef })
  const { showTags, showOptions, setShowOptions, showUntagged, setShowUntagged, showDays, setShowDays } = settings
  const { searchQuery, tuningRef, applyTuningRef, reflowRef, visibilityRef, askingReset, setAskingReset, handleResetLayout } = settings
  const localGraph = useLocalGraph({ names, data, sceneLocalRef, localWhyRef, pictureRef, selectionRef, returnToRef })
  const { localOn, localFocus, setLocalFocus, localDepth, localOnRef, focusOn, focusOnSlotRef } = localGraph
  useGraphSettingsApplied({ settings, applySwitchesRef })
  // The lines the card leaves out: a property unticked, or every one with Show properties off.
  // The scene hides them where it stands, no node moved.
  const lineFilter = useGraphLineFilter({ lines, showProperties: settings.showProperties, sceneLocalRef, localWhyRef, pictureRef })
  const { linesRef } = lineFilter

  // A whole layout under way, for the badge: how far it has come in percent,
  // once it has run `LAYING_OUT_AFTER_MS`; null otherwise (EA14d, part 4).
  // The badge holds it (graph-view/LayingOutBadge.tsx), so a step of the
  // layout draws the badge alone.
  const layingOutRef = useRef<SetLayingOut | null>(null)
  const setLayingOut = useCallback<SetLayingOut>((value) => {
    layingOutRef.current?.(value)
  }, [])
  const handleZoomToFit = () => {
    fitToViewportRef.current?.()
  }

  const local = useLocalShape({ data, names, localOn, localFocus, setLocalFocus, localDepth, showTags, showOptions, showUntagged, showDays, hidden: lineFilter.hidden })
  // What the scene is built from: the local graph's shape, or the whole graph's.
  const graph: GraphShape | null = local ?? data

  // Where each node starts (`seedPlaces`, lib/graph-seeds.ts).
  const seeded = useMemo(() => {
    if (!graph) return null
    return seedPlaces(graph, lastSceneRef.current, mapSceneRef.current, tuningRef.current.linkDistance)
  }, [graph, tuningRef])

  const { searching, searchMatches, searchHidden, hiddenLabel } = useGraphFind({ searchQuery, data, graph, names, showTags, showOptions, showUntagged, showDays })
  const { saveInTurns, getBlockTags, graphNames } = useGraphCalls()

  // Build / rebuild the scene and its layout when data changes. The
  // canvas is painted imperatively, a frame at a time, so React never pays
  // for a tick, a zoom frame or a hover. A node is its index in the shape,
  // in slot order; its id and label are read by slot as they're needed
  // (EA14d, part 3, lib/graph-names.ts).
  useEffect(() => {
    if (!graph || !seeded || graph.slots.length === 0) return
    // Hidden, the scene stands as it is; the rebuild runs at the next show.
    if (!shownRef.current) {
      needsBuildRef.current = true
      return
    }
    // The scene from the shape, and what the concerns share (graph-view/run.ts).
    const made = createRun({
      shape: graph,
      seeded,
      names,
      lines,
      containerRef,
      canvasRef,
      glCanvasRef,
      pictureCanvasRef,
      mirrorRef,
      shownRef,
      tagColorsRef,
      tuningRef,
      visibilityRef,
      localWhyRef,
      sceneLocalRef,
      lastSceneRef,
      mapSceneRef,
      selectionRef,
      returnToRef,
      pictureRef,
      pictureEndsRef,
      localOnRef,
      focusOnSlotRef,
      fitToViewportRef,
      applyFocusRef,
      applySearchRef,
      applySwitchesRef,
      linesRef,
      applyTintsRef,
      applyTuningRef,
      reflowRef,
      restRef,
      openBlock,
      navigateToTag,
      setTooltip,
      moveTooltip,
      showPreview,
      schedulePreviewHide,
      saveInTurns,
      getBlockTags,
      graphNames,
      setLayingOut,
    })
    if (made === null) return
    const run: GraphRun = made

    // Frames, paints, tints, the WebGL context, the canvas's size and the observers (graph-view/frames.ts).
    const uninstallFrames = installFrames(run)

    // Labels measured, names forgotten, and where each label shows (graph-view/labels.ts).
    const uninstallLabels = installLabels(run)

    // What the lines say: their arrowheads and names (graph-view/line-marks.ts).
    const uninstallLineMarks = installLineMarks(run)

    // The drag, saving places, and the pointer's point and node (graph-view/drag.ts).
    const uninstallDrag = installDrag(run)

    // Click and double click, hover, the tooltip, the Alt preview and the pointer (graph-view/hover.ts).
    const uninstallHover = installHover(run)

    // Bounds, fit, the zoom's floor, d3-zoom, the wheel, presses on the background, the first fit and Zoom to fit (graph-view/camera.ts).
    const uninstallCamera = installCamera(run)

    // "Show in graph", the local graph's return and framing, and the search's highlight (graph-view/focus.ts).
    const uninstallFocus = installFocus(run)

    // The whole graph's layout: the GPU's runs, the badge's progress, levels and the finish (graph-view/layout-whole.ts).
    const uninstallLayoutWhole = installLayoutWhole(run)

    // A drag's hold, a neighbourhood's settle, a local graph's open and the map's, tuning, reflow and the rest (graph-view/layout-local.ts).
    const uninstallLayoutLocal = installLayoutLocal(run)

    // The probes' snapshot and the picture this scene leaves (graph-view/snapshot.ts).
    const uninstallSnapshot = installSnapshot(run)
    run.requestFrame()

    return () => {
      uninstallSnapshot()
      run.alive = false
      uninstallLayoutLocal()
      uninstallLayoutWhole()
      uninstallFocus()
      uninstallCamera()
      uninstallHover()
      uninstallDrag()
      uninstallLineMarks()
      uninstallLabels()
      uninstallFrames()
    }
  }, [graph, seeded, names, lines, openBlock, navigateToTag, showPreview, schedulePreviewHide, moveTooltip, buildTick, linesRef, setTooltip, tuningRef, visibilityRef, applyTuningRef, reflowRef, localOnRef, focusOnSlotRef, saveInTurns, getBlockTags, graphNames, setLayingOut])

  // A colour picked while the graph is open tints the scene again, the
  // layout untouched. The build effect tints what it makes itself, so a
  // rebuild for any reason paints coloured from its first frame.
  useEffect(() => {
    applyTintsRef.current?.()
  }, [tagColors, graph])

  useShowInGraph({ focusBlockId, data, graph, localOnRef, focusOn, setShowUntagged, setShowDays, setShowOptions, applyFocusRef })

  // Apply / clear search highlight when matches or the graph change.
  useEffect(() => {
    applySearchRef.current?.(searchMatches, searching)
  }, [searchMatches, searching])

  if (error) {
    return (
      <div className="graph-view graph-view--empty">
        <EmptyState className="graph-empty-message">Couldn't load graph: {error}</EmptyState>
      </div>
    )
  }

  if (loading && !data) {
    return <div className="graph-view graph-view--loading">Loading graph…</div>
  }


  if (data && data.slots.length === 0) {
    return (
      <div className="graph-view graph-view--empty">
        <EmptyState className="graph-empty-message">
          No connections yet — tag or link some blocks to see them here.
        </EmptyState>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="graph-view">
      {graph && (
        <div className="graph-stats">
          {graph.slots.length} nodes · {graph.source.length} edges
          <LayingOutBadge setterRef={layingOutRef} />
        </div>
      )}
      <GraphControls
        settings={settings}
        lineFilter={lineFilter}
        localGraph={localGraph}
        local={local}
        searchHidden={searchHidden}
        hiddenLabel={hiddenLabel}
        handleZoomToFit={handleZoomToFit}
      />
      <canvas ref={glCanvasRef} className="graph-gl" aria-hidden="true" />
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        role="img"
        aria-label={graph ? `Graph of ${graph.slots.length} nodes and ${graph.source.length} edges` : 'Graph'}
      />
      <canvas ref={pictureCanvasRef} className="graph-picture" aria-hidden="true" />
      <BackdropMirror host=".graph-backdrop" className="graph-mirror" canvasRef={mirrorRef} />
      {askingReset && (
        <ConfirmDialog
          title="Reset the layout?"
          body={<p>Every node’s place goes, and the graph lays itself out again. Undo can’t bring the places back.</p>}
          confirmLabel="Reset layout"
          destructive
          onConfirm={() => void handleResetLayout()}
          onCancel={() => setAskingReset(false)}
        />
      )}
      {preview && (
        <GraphNodePreview
          key={preview.blockId}
          blockId={preview.blockId}
          x={preview.x}
          y={preview.y}
          onPointerEnter={enterPreview}
          onPointerLeave={leavePreview}
          onHoist={(id) => {
            setPreview(null)
            void openBlock(id)
          }}
        />
      )}
      {tooltip && <GraphTooltip tooltip={tooltip} tooltipElRef={tooltipElRef} tagColors={tagColors} />}
    </div>
  )
}
