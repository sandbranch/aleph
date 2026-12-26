import { useState } from 'react'
import type { NameChoice } from '@aleph/shared'
import { useEscapeLayer } from '../../hooks/useEscapeLayer.js'
import { nameWhereYouAre, useYourPlaces } from '../../hooks/useYourPlaces.js'
import { Button } from '../buttons/Button.js'
import { Switch } from '../buttons/Switch.js'
import { TextInput } from '../buttons/TextInput.js'
import { Icon } from '../Icon.js'
import { SettingsEmpty, SettingsFold, SettingsGroup, SettingsRow } from './SettingsLayout.js'

// Settings › Places' list of the places you named (docs/plans/where-made.md and
// docs/plans/your-places-once.md), each listed once: naming where one of them
// already is takes it, or asks whether the name is another of its names or a
// separate place; each row's switch says whether notes made there link to it,
// and its trash button removes the place, to the Trash, in one undo step.
// Motion: the question grows in under the field as a fold does; a row leaves
// with none; the toasts and the confirm take their own.

export function YourPlaces({ on }: { on: boolean }) {
  const { places, refresh, setLinked, remove, confirmDialog } = useYourPlaces()
  return (
    <SettingsGroup
      title="Your locations"
      note="A node made inside one of your locations links to it, ahead of the neighbourhood around it. Turn one off, and nodes made there record nothing."
      actions={<Naming disabled={!on} onNamed={refresh} />}
    >
      {places.length === 0 && <SettingsEmpty>No locations yet. Name where you are to add one.</SettingsEmpty>}
      {places.map((p) => (
        <SettingsRow key={p.id} label={p.name} description={p.quiet ? 'Nodes made here record no location.' : 'Nodes made here link to it.'}>
          <Switch
            checked={!p.quiet}
            onChange={(linked) => {
              setLinked(p, linked)
            }}
            label={`Link notes made at ${p.name}`}
          />
          <Button
            variant="ghost"
            iconOnly
            aria-label={`Delete ${p.name}`}
            title={`Delete ${p.name}`}
            onClick={() => {
              remove(p)
            }}
          >
            <Icon name="delete" size={16} />
          </Button>
        </SettingsRow>
      ))}
      {confirmDialog}
    </SettingsGroup>
  )
}

/** The button that names where you stand, the field it opens, and the question under it. */
function Naming({ disabled, onNamed }: { disabled: boolean; onNamed: () => void }) {
  const [open, setOpen] = useState(false)
  if (!open) {
    return (
      <Button
        disabled={disabled}
        onClick={() => {
          setOpen(true)
        }}
      >
        Name where you are…
      </Button>
    )
  }
  return (
    <NamingField
      onClose={() => {
        setOpen(false)
      }}
      onNamed={onNamed}
    />
  )
}

function NamingField({ onClose, onNamed }: { onClose: () => void; onNamed: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // The place of yours asked about, while the name typed waits for your answer.
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null)
  // Escape is Cancel, and leaves Settings open.
  useEscapeLayer(onClose)

  const name = async (choice?: NameChoice) => {
    const typed = text.trim()
    if (typed === '' || busy) return
    setBusy(true)
    const said = await nameWhereYouAre(typed, choice)
    setBusy(false)
    if (said === 'done') {
      onNamed()
      onClose()
    } else if (said !== null) setAsking(said)
  }

  return (
    <div className="place-naming">
      <div className="place-naming-line">
        <TextInput
          autoFocus
          aria-label="The place's name"
          placeholder="Name this location…"
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            // The question was about the name as it stood.
            setAsking(null)
          }}
          onKeyDown={(e) => e.key === 'Enter' && void name()}
        />
        <Button disabled={busy} onClick={() => void name()}>
          {busy ? 'Reading where you are…' : 'Name it'}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <SettingsFold open={asking !== null}>
        {asking !== null && (
          <div className="place-naming-ask">
            <p>{`${asking.name} is already here. Is “${text.trim()}” another name for it, or a separate location?`}</p>
            <div className="place-naming-line">
              <Button disabled={busy} onClick={() => void name({ as: 'other-name', id: asking.id })}>
                {`Another name for ${asking.name}`}
              </Button>
              <Button disabled={busy} onClick={() => void name({ as: 'separate', id: asking.id })}>
                Separate location
              </Button>
            </div>
          </div>
        )}
      </SettingsFold>
    </div>
  )
}
