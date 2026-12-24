import { useState } from 'react'
import type { GraphSettings } from '../../hooks/useGraphSettings.js'
import type { LocalGraph } from '../../hooks/useLocalGraph.js'
import { LOCAL_DEPTHS, type LocalDepth, type LocalShape } from '../../lib/graph-local.js'
import { TUNING_SLIDERS } from '../../lib/graph-tuning.js'
import { Button } from '../buttons/Button.js'
import { SegmentedControl } from '../buttons/SegmentedControl.js'
import { Switch } from '../buttons/Switch.js'
import { TextInput } from '../buttons/TextInput.js'
import { CollapsibleBody } from '../CollapsibleBody.js'
import { DisclosureToggle } from '../DisclosureToggle.js'
import { Icon } from '../Icon.js'

interface GraphControlsProps {
  settings: GraphSettings
  localGraph: LocalGraph
  local: LocalShape | null
  searchHidden: { slots: number[]; switches: string[] } | null
  hiddenLabel: string | null
  handleZoomToFit: () => void
}

/** The Graph's card: search, the local graph, the four switches, the tuning, Zoom to fit and Reset layout. */
export function GraphControls({ settings, localGraph, local, searchHidden, hiddenLabel, handleZoomToFit }: GraphControlsProps) {
  const { panelOpen, setPanelOpen, searchQuery, setSearchQuery, setAskingReset } = settings
  const { localOn, turnLocal, focusLabel, localDepth, pickDepth } = localGraph
  return (
    <div className={`graph-controls ${panelOpen ? 'graph-controls--open' : 'graph-controls--collapsed'}`}>
      <button type="button" className="graph-controls-header" onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen}>
        <span className="graph-controls-title">Graph</span>
        <Icon name={panelOpen ? 'chevron_up' : 'chevron_down'} size={16} className="graph-controls-chevron" />
      </button>
      {/* The card's body is a disclosure's panel: it grows and shrinks on
          the tween every disclosure takes (design-system rule 2, D16). */}
      <CollapsibleBody open={panelOpen} className="graph-controls-fold">
        <div className="graph-controls-body">
          <div className="graph-control-row graph-control-row--stacked">
            <span className="graph-control-label">Search</span>
            <TextInput
              search
              clearable
              boxClassName="graph-search-box"
              className="graph-search-input"
              placeholder="Find a node…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          {searchHidden !== null && (
            <div className="graph-search-hidden">
              {searchHidden.slots.length === 1 ? (
                <>
                  <span className="graph-search-hidden-name">{hiddenLabel ?? 'The match'}</span> is hidden
                </>
              ) : (
                `${searchHidden.slots.length} matches are hidden`
              )}
              {`: ${searchHidden.switches.join(' and ')} ${searchHidden.switches.length === 1 ? 'is' : 'are'} off`}
            </div>
          )}
          <label className="graph-control-row">
            <span className="graph-control-label">Local graph</span>
            <Switch checked={localOn} onChange={turnLocal} />
          </label>
          {localOn && (
            <>
              <div className="graph-local-focus">
                {local !== null && focusLabel !== null ? (
                  <>
                    Around <span className="graph-local-focus-name">{focusLabel}</span>
                  </>
                ) : (
                  'Click a node to focus on it'
                )}
              </div>
              <div className="graph-control-row graph-control-row--still">
                <span className="graph-control-label">Depth</span>
                <SegmentedControl
                  label="Depth"
                  segments={LOCAL_DEPTHS.map((d) => ({ id: String(d), label: String(d) }))}
                  value={String(localDepth)}
                  onChange={(id) => pickDepth(Number(id) as LocalDepth)}
                />
              </div>
            </>
          )}
          <GraphSwitchRows settings={settings} />
          <GraphTuning settings={settings} />
          <div className="graph-controls-actions">
            <Button variant="ghost" className="graph-controls-action" onClick={handleZoomToFit}>
              <Icon name="zoom_fit" size={16} />
              Zoom to fit
            </Button>
            {/* A local graph's places are kept for the session alone: nothing to reset. */}
            {local === null && (
              <Button variant="ghost" className="graph-controls-action graph-controls-action--danger" onClick={() => setAskingReset(true)}>
                <Icon name="arrow_counterclockwise" size={16} />
                Reset layout
              </Button>
            )}
          </div>
        </div>
      </CollapsibleBody>
    </div>
  )
}

/** The card's four switches: a flip the user makes reflows the scene. */
function GraphSwitchRows({ settings }: { settings: GraphSettings }) {
  const { showTags, setShowTags, showOptions, setShowOptions, showUntagged, setShowUntagged, showDays, setShowDays, switchFlipped } = settings
  return (
    <>
      <label className="graph-control-row">
        <span className="graph-control-label">Show tags</span>
        <Switch
          checked={showTags}
          onChange={(on) => {
            switchFlipped()
            setShowTags(on)
          }}
        />
      </label>
      <label className="graph-control-row">
        <span className="graph-control-label">Show options</span>
        <Switch
          checked={showOptions}
          onChange={(on) => {
            switchFlipped()
            setShowOptions(on)
          }}
        />
      </label>
      <label className="graph-control-row">
        <span className="graph-control-label">Show untagged</span>
        <Switch
          checked={showUntagged}
          onChange={(on) => {
            switchFlipped()
            setShowUntagged(on)
          }}
        />
      </label>
      <label className="graph-control-row">
        <span className="graph-control-label">Show days</span>
        <Switch
          checked={showDays}
          onChange={(on) => {
            switchFlipped()
            setShowDays(on)
          }}
        />
      </label>
    </>
  )
}

/** The card's tuning sliders; a force slider re-settles the layout live. */
function GraphTuning({ settings }: { settings: GraphSettings }) {
  const { tuning, setTuning, forceTuneRef } = settings
  const [open, setOpen] = useState(false)
  return (
    <div className="graph-tuning">
      <DisclosureToggle
        expanded={open}
        onToggle={() => {
          setOpen((o) => !o)
        }}
        label="Tuning"
      />
      {/* The section is a disclosure's panel: it grows and shrinks on the
          tween every disclosure takes (design-system rule 2). */}
      <CollapsibleBody open={open} className="graph-tuning-fold">
        <div className="graph-tuning-body">
          {TUNING_SLIDERS.map(({ key, label, min, max, step, force }) => (
            <label key={key} className="graph-tuning-row">
              <span className="graph-tuning-label">
                {label}
                <span className="graph-tuning-value">{key === 'linkDistance' ? tuning[key] : tuning[key].toFixed(2)}</span>
              </span>
              <input
                type="range"
                className="graph-tuning-slider"
                min={min}
                max={max}
                step={step}
                value={tuning[key]}
                onChange={(e) => {
                  const value = Number(e.target.value)
                  if (force) forceTuneRef.current = true
                  setTuning((t) => ({ ...t, [key]: value }))
                }}
              />
            </label>
          ))}
        </div>
      </CollapsibleBody>
    </div>
  )
}
