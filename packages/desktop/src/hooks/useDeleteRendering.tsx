import { useCallback, useContext, useRef, useState } from 'react'
import { shownText } from '../lib/shown-text.js'
import type { ReactNode } from 'react'
import { LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, type Placement, type TagUsage, canonicalTagName, displayTagName } from '@aleph/shared'
import { TagName } from '../components/TagName.js'
import { ConfirmDialog } from '../components/ConfirmDialog.js'
import { PickerPopover, type PickerItem } from '../components/picker/PickerPopover.js'
import { DataVersionContext, useDataVersion } from '../contexts/DataVersion.js'
import { contentToPlainText } from '../lib/render-links.js'
import { maybeCollapseWrapper } from '../lib/wrapper-collapse.js'
import {
  historyStore,
  recordDeleteRendering,
  recordDeleteTag,
  recordReplaceTag,
  recordDissolveLibraryNode,
} from '../services/history/index.js'
import { localDataService } from '../services/local-data-service.js'
import { useLibraryDissolve } from './useLibraryDissolve.js'
import { Button } from '../components/buttons/Button.js'

/** One rendering of a block, as much as deleting it needs. */
export interface RenderingToDelete {
  blockId: string
  /** The block's text. For a tag block, the tag's name. */
  content: string
  placement: Placement
  /** The block this rendering sits under, as the surface renders it. */
  parentBlockId: string
  /** For collapsing a sole-link wrapper parent the delete leaves empty. */
  parentPlacementId: string | null
  grandparentBlockId: string | null
}

/**
 * What "Delete block" means for one rendering, for every surface that offers
 * it: an outline row, and a hoisted title standing for its row in the parent
 * view.
 *
 * - The main process decides the rest (`deleteRendering`, O7): another
 *   place remains, or the node is tagged, or a property value uses it →
 *   only this placement goes; otherwise the node is trashed.
 * - A top-level Library row deletes the node, and what used it keeps plain
 *   text (`useLibraryDissolve`); it asks first when anything does.
 * - A tag block deletes the TAG: it is stripped from every block carrying
 *   it. Trashing only the heading left the loader to recreate the tag on the
 *   next sync. That destroys something the user cannot see from here, so it
 *   asks first, through the dialog this hook returns.
 *
 * `deleteRendering` resolves `'deleted'` once the delete has landed, or
 * `'confirming'` when it opened a dialog. `onDeleted` runs after either
 * path completes, the dialog paths included.
 */
export function useDeleteRendering(onDeleted?: () => void): {
  deleteRendering: (r: RenderingToDelete) => Promise<'deleted' | 'confirming'>
  confirmDialog: ReactNode
} {
  const { bump } = useDataVersion()
  const { subscribe } = useContext(DataVersionContext)
  // Set when the user asked to delete a tag and has not yet answered for it.
  const [pendingTagDelete, setPendingTagDelete] = useState<{ tag: string; usage: TagUsage } | null>(null)
  const { requestDissolve, confirmDialog: libraryDialog } = useLibraryDissolve()

  const deleteRendering = useCallback(async (r: RenderingToDelete): Promise<'deleted' | 'confirming'> => {
    if (r.placement.parentId === TAGS_BLOCK_ID) {
      const usage = await localDataService.getTagUsage(r.content)
      setPendingTagDelete({ tag: r.content, usage })
      return 'confirming'
    }
    const refresh = () => {
      // Its change set lands the rest: the list, the tag pages it left.
      bump()
      onDeleted?.()
    }
    if (r.placement.parentId === LIBRARY_BLOCK_ID) {
      const outcome = await requestDissolve([r.blockId], [shownText(r.blockId, contentToPlainText(r.content), subscribe, r.content)], async () => {
        await historyStore.batch('delete-block', () => recordDissolveLibraryNode(r.blockId), r.blockId)
        refresh()
      })
      return outcome === 'done' ? 'deleted' : 'confirming'
    }
    await historyStore.batch('delete-block', async () => {
      await recordDeleteRendering(r.placement.id, r.blockId, r.parentBlockId, r.placement.position)
      await maybeCollapseWrapper(r.parentBlockId, r.parentPlacementId, r.grandparentBlockId, bump)
    }, r.blockId)
    refresh()
    return 'deleted'
  }, [bump, onDeleted, requestDissolve, subscribe])

  // A tag in use can go to another in its place (docs/plans/tag-deletion.md,
  // Replace with another tag): picked here, the confirm replaces.
  const [replaceWith, setReplaceWith] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const replaceRef = useRef<HTMLButtonElement>(null)
  const closeTagDialog = () => {
    setPendingTagDelete(null)
    setReplaceWith(null)
    setPicking(false)
  }
  const loadReplacements = async (query: string): Promise<PickerItem[]> => {
    if (pendingTagDelete === null) return []
    const old = pendingTagDelete.tag
    const names = (await localDataService.searchTags(query.trim())).filter((t) => t !== old)
    const items: PickerItem[] = names.map((t) => ({ id: `tag:${t}`, label: displayTagName(t), content: <TagName tag={t} /> }))
    const typed = canonicalTagName(query)
    if (typed !== '' && typed !== old && !names.includes(typed)) {
      items.push({ id: `create:${typed}`, label: `Create ${displayTagName(typed)}`, content: <>Create <TagName tag={typed} /></> })
    }
    return items
  }

  const confirmDialog = pendingTagDelete && (
    <ConfirmDialog
      title={
        replaceWith === null
          ? <>Delete <TagName tag={pendingTagDelete.tag} />?</>
          : <>Replace <TagName tag={pendingTagDelete.tag} /> with <TagName tag={replaceWith} />?</>
      }
      body={
        replaceWith === null
          ? <TagDeleteWarning tag={pendingTagDelete.tag} usage={pendingTagDelete.usage} />
          : <TagReplaceWarning tag={pendingTagDelete.tag} next={replaceWith} usage={pendingTagDelete.usage} />
      }
      confirmLabel={replaceWith === null ? 'Delete tag' : <>Replace with <TagName tag={replaceWith} /></>}
      destructive={replaceWith === null}
      other={
        pendingTagDelete.usage.blockCount + pendingTagDelete.usage.searchNodeCount + pendingTagDelete.usage.extendedByCount > 0 ? (
          <>
            <Button
              ref={replaceRef}
              aria-haspopup="listbox"
              onClick={() => { setPicking((p) => !p) }}
            >
              {replaceWith === null ? 'Replace with…' : 'Another tag…'}
            </Button>
            {picking && (
              <PickerPopover
                anchorEl={replaceRef.current}
                trigger={replaceRef.current}
                load={loadReplacements}
                isSelected={(item) => replaceWith !== null && item.id === `tag:${replaceWith}`}
                onPick={(item) => {
                  setPicking(false)
                  setReplaceWith(item.id.slice(item.id.indexOf(':') + 1))
                }}
                onClose={() => { setPicking(false) }}
                placeholder="Search or create a tag…"
                emptyText="No other tags. Type a name to create one."
              />
            )}
          </>
        ) : undefined
      }
      onCancel={closeTagDialog}
      onConfirm={() => {
        const tag = pendingTagDelete.tag
        const next = replaceWith
        closeTagDialog()
        void (next === null ? recordDeleteTag(tag) : recordReplaceTag(tag, next)).then(() => {
          bump()
          onDeleted?.()
        })
      }}
    />
  )

  return { deleteRendering, confirmDialog: confirmDialog || libraryDialog }
}

const count = (n: number) => n.toLocaleString('en')

/** Sentences joined into one paragraph, each a node of its own. */
function Sentences({ said }: { said: ReactNode[] }) {
  return (
    <p>
      {said.map((s, i) => (
        <span key={i}>
          {i > 0 && ' '}
          {s}
        </span>
      ))}
    </p>
  )
}

/**
 * What replacing a tag does, a whole sentence per count (a zero leaves its
 * sentence out): its nodes take the other, the searches and the tags that
 * named it name the other, then it is deleted, every value its properties
 * hold staying, and its template's copies nobody edited going.
 */
function TagReplaceWarning({ tag, next, usage }: { tag: string; next: string; usage: TagUsage }) {
  const { blockCount, searchNodeCount, extendedByCount } = usage
  const old = <TagName tag={tag} />
  const name = <TagName tag={next} />
  const counts: ReactNode[] = []
  if (blockCount > 0) {
    counts.push(
      blockCount === 1
        ? <>The node carrying {old} takes {name}.</>
        : <>The <strong>{count(blockCount)} nodes</strong> carrying {old} take {name}.</>,
    )
  }
  if (searchNodeCount > 0) {
    counts.push(
      searchNodeCount === 1
        ? <>The search node that filters on {old} filters on {name}.</>
        : <>The <strong>{count(searchNodeCount)} search nodes</strong> that filter on {old} filter on {name}.</>,
    )
  }
  if (extendedByCount > 0) {
    counts.push(
      extendedByCount === 1
        ? <>The tag that extends {old} extends {name}.</>
        : <>The <strong>{count(extendedByCount)} tags</strong> that extend {old} extend {name}.</>,
    )
  }
  const after: ReactNode[] =
    blockCount > 0
      ? [
          <>Then {old} is deleted, and every value in its properties stays on its node.</>,
          'What its template added goes to the Trash, unless someone edited it.',
          <>Each node that didn’t carry {name} gets its template.</>,
        ]
      : [<>Then {old} is deleted.</>]
  return (
    <>
      {counts.length > 0 && <Sentences said={counts} />}
      <Sentences said={[...after, 'Undo puts everything back.']} />
    </>
  )
}

/**
 * What deleting a tag costs, a whole sentence per count.
 *
 * The counts appear because each is affected differently: the nodes lose
 * the tag, the search nodes keep a filter naming a tag nothing carries and
 * find nothing by it until someone edits them, and the tags that extend it
 * stop passing on its properties. A zero leaves its sentence out: "It is on
 * 0 nodes" is a sentence about nothing. The first sentence names the tag;
 * the ones after it say "it".
 */
function TagDeleteWarning({ tag, usage }: { tag: string; usage: TagUsage }) {
  const { blockCount, searchNodeCount, extendedByCount } = usage
  const name = <TagName tag={tag} />
  const counts: ReactNode[] = []
  const it = () => (counts.length === 0 ? name : 'it')
  if (blockCount > 0) {
    counts.push(
      blockCount === 1
        ? <><strong>1 node</strong> carries {it()}.</>
        : <><strong>{count(blockCount)} nodes</strong> carry {it()}.</>,
    )
  }
  if (searchNodeCount > 0) {
    counts.push(
      searchNodeCount === 1
        ? <><strong>1 search node</strong> filters on {it()}.</>
        : <><strong>{count(searchNodeCount)} search nodes</strong> filter on {it()}.</>,
    )
  }
  if (extendedByCount > 0) {
    counts.push(
      extendedByCount === 1
        ? <><strong>1 tag</strong> extends {it()}.</>
        : <><strong>{count(extendedByCount)} tags</strong> extend {it()}.</>,
    )
  }
  if (counts.length === 0) return <Sentences said={[<>Nothing uses {name}.</>, 'Undo brings it back.']} />
  const after: ReactNode[] = []
  if (blockCount > 0) {
    after.push(
      blockCount === 1
        ? 'The node loses the tag. It keeps the values it holds in the tag’s properties, and what the tag’s template added.'
        : 'Each node loses the tag. It keeps the values it holds in the tag’s properties, and what the tag’s template added.',
    )
  }
  if (searchNodeCount > 0) {
    after.push(
      searchNodeCount === 1
        ? 'That search node’s filter on the tag matches nothing until you change it.'
        : 'Those search nodes’ filters on the tag match nothing until you change them.',
    )
  }
  if (extendedByCount > 0) {
    // T7: what they inherited from it goes with it.
    after.push(
      extendedByCount === 1
        ? <>That tag loses the properties {name} gave it. Its nodes keep the values they hold in them, and what {name}’s template added.</>
        : <>Those tags lose the properties {name} gave them. Their nodes keep the values they hold in them, and what {name}’s template added.</>,
    )
  }
  return (
    <>
      <Sentences said={counts} />
      <Sentences said={[...after, 'Undo puts everything back.']} />
    </>
  )
}
