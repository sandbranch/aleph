import { RowList } from "../contexts/RowsModelContext.js";
import { RANK } from "../lib/visible-rows.js";
import { useCallback, useMemo, useState } from "react";
import { DAY_NAMES, MONTH_NAMES, type TrashEntry, now as clockNow } from "@aleph/shared";
import { localDataService } from "../services/local-data-service.js";
import { linkTargetsOf, useDataVersion, useShowBlocks } from "../contexts/DataVersion.js";
import { TRASH_TOPIC } from "../services/data-version-bridge.js";
import { useListWindow } from "../hooks/useListWindow.js";
import { READ_PAST_VIEW } from "../lib/row-window.js";
import { RowWindow } from "./outliner/RowWindow.js";
import {
  seenPathFrom,
  useNavigationContext,
} from "../contexts/NavigationContext.js";
import { listingRow } from "../lib/decoration.js";
import { EntryPath } from "./Crumbs.js";
import { Icon } from "./Icon.js";
import { OutlineItem } from "./OutlineItem.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { OutlinerShell } from "./outliner/OutlinerShell.js";
import { ExpansionDepthBoundary } from "../contexts/ExpansionDepthContext.js";
import { useScrollingFlag } from "../hooks/useScrollingFlag.js";
import { Button } from './buttons/Button.js'
import { EmptyState } from './EmptyState.js'
import { contentToPlainText } from '../lib/render-links.js'
import { useShownText } from '../hooks/useShownText.js'
import { present } from '@aleph/shared'
import { showToast } from '../lib/toast.js'
import { relinkedText } from '../lib/relinked-toast.js'

// The Trash (TV1, docs/plans/trash-view.md): every trashed block, newest
// first, listed from the index, which keeps their rows (EA4,
// docs/plans/ea4-trash-from-the-index.md). Each is a row as any row is
// (`OutlineItem`, rule §10), as wide as an outline's, with where it was and
// when it went on the line above it; its rows open under it, read-only as
// it is (the shell's `readOnly`), to see what you are deleting; a link in
// them opens its target. Restore puts it back where it was, one undo step;
// Delete for good, and Empty trash, ask first. The empty words wait for the
// list. It scrolls through
// every entry by window (EA10, docs/plans/ea10-long-lists-by-window.md, §5):
// the entries around the view are read as it reaches them. A value taken
// out of its field names the row it came from by that row's path, then the
// field's name, read as they are now (docs/plans/restore-puts-links-back.md).

/** The day a time falls on, as its midnight. */
const dayOf = (at: number): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/**
 * A day's heading in the Trash: "Today", "Yesterday", "Monday, 10
 * November", with its year when it isn't this one (your answer of
 * 2026-11-13: entries under the day they went, newest first, and no time
 * of their own).
 */
function trashDay(at: number, now = clockNow()): string {
  const d = new Date(at);
  const days = Math.round((dayOf(now) - dayOf(at)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const year =
    d.getFullYear() === new Date(now).getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${String(DAY_NAMES[d.getDay()])}, ${d.getDate()} ${String(MONTH_NAMES[d.getMonth()])}${year}`;
}

/** The path an entry's line shows: a value's row and its path, or where the entry stood. */
const pathOf = (t: TrashEntry) => t.from?.ancestors ?? t.entry.ancestors;

/** The Trash's windows, read in one call. */
const readTrash = (windows: ReadonlyArray<readonly [number, number]>) => localDataService.readTrashWindows(windows);

const TRASH_TOPICS = [TRASH_TOPIC];

export function TrashView() {
  // Marks the view while its scroller moves, so an entry's buttons wait for
  // the scroll under the pointer too (D123).
  const viewRef = useScrollingFlag<HTMLDivElement>();
  // What a Delete for good or an Empty trash asks about: the entry's ids and
  // its text, for the question's title, or everything.
  const [asking, setAsking] = useState<{ ids: string[]; all: boolean; label: string } | null>(
    null,
  );
  const shownOf = useShownText();
  const askAbout = (t: TrashEntry) =>
    { setAsking({ ids: t.ids, all: false, label: shownOf(t.entry.block.id, contentToPlainText(t.entry.block.content), t.entry.block.content) || "Untitled" }) };
  const { bump } = useDataVersion();
  // What goes in or out of the trash lands its list, and an entry's block
  // changed or moved its row (EA6), or a node its text links to changed
  // the tags its row draws (its facts' links).
  const held = useListWindow<TrashEntry>("trash", readTrash, TRASH_TOPICS, null, "the trash");
  const entries = useMemo(() => held.held.map(([, t]) => t), [held.held]);
  const { navigateToBlock, jumpToBlock } = useNavigationContext();
  // A link in a trashed row opens its target, as a link in any row does: a
  // jump, which Back returns from to the Trash (your word of 2026-11-16).
  // The rows' own hoists come here too, and go nowhere: a trashed block has
  // no place to open (`jumpToBlock`), and a link to one is struck through.
  const openLink = useCallback(
    (blockId: string) => void jumpToBlock(blockId, "link"),
    [jumpToBlock],
  );
  // A value's entry names its row and its field by id: a rename of either
  // writes that node's row alone, so the window's check reads them too.
  const links = useMemo(() => {
    const named = entries.flatMap((e) => (e.from === null ? [] : [e.from.rowId, ...(e.from.fieldId === null ? [] : [e.from.fieldId])]));
    return [...new Set([...linkTargetsOf(entries.map((e) => e.entry)), ...named])].sort();
  }, [entries]);
  // The rows on each entry's path are named too: an edit or an undo that
  // changes one's text reads the window again (#1949).
  const shown = useMemo(() => [...new Set(entries.flatMap((e) => [e.entry.block.id, ...pathOf(e).map((a) => a.blockId)]))], [entries]);
  useShowBlocks(TRASH_TOPIC, shown, [], links);

  // A Restore that put back links a Delete everywhere made plain says how
  // many (docs/plans/restore-puts-links-back.md).
  const restore = useCallback(
    async (id: string) => {
      const restored = await localDataService.restoreFromTrash(id);
      if (restored.relinked !== null) showToast(relinkedText(restored.relinked));
      bump();
    },
    [bump],
  );

  const gone = useCallback(async () => {
    if (asking === null) return;
    setAsking(null);
    if (asking.all) await localDataService.emptyTrash();
    else await localDataService.deleteForGood(asking.ids);
    bump();
  }, [asking, bump]);

  /**
   * An entry: its day's heading when it is the day's first, where it was,
   * its actions, and its row. The entry before it decides the heading; the
   * window reads past the view, so it is held when its successor shows.
   */
  const renderEntry = (t: TrashEntry, before: TrashEntry | undefined) => (
  <div key={t.ids[0]} className="references-entry trash-entry">
    {(before === undefined || dayOf(before.trashedAt) !== dayOf(t.trashedAt)) && (
      <div className="view-group-label trash-day">{trashDay(t.trashedAt)}</div>
    )}
    {/* Where it was, folding before it reaches the copies' count; the
        two actions after, shown while the entry is pointed at or
        holds focus. The row below keeps an outline row's width. */}
    <div className="trash-entry-line">
      <EntryPath
        ancestors={pathOf(t)}
        libraryAlone
        field={t.from?.field ?? undefined}
        closedFrom={t.from !== null && !t.from.rowLive ? t.from.ancestors.length - 1 : undefined}
        onNavigate={(index) => {
          const target = pathOf(t)[index];
          if (!target) return;
          const path = pathOf(t)
            .slice(0, index)
            .map((a) => a.blockId);
          navigateToBlock(
            target.blockId,
            path,
            seenPathFrom(path),
            "reference",
          );
        }}
      />
      {t.ids.length > 1 && (
        <span className="trash-entry-when">{`${t.ids.length.toLocaleString("en")} copies`}</span>
      )}
      <Button
        variant="ghost"
        iconOnly
        className="trash-entry-action"
        aria-label="Restore"
        title="Restore"
        onClick={() => void restore(present(t.ids[0]))}
      >
        <Icon name="arrow_undo" size={16} />
      </Button>
      <Button
        variant="ghost"
        iconOnly
        className="trash-entry-action"
        aria-label="Delete for good"
        title="Delete for good…"
        onClick={() => { askAbout(t) }}
      >
        <Icon name="delete" size={16} />
      </Button>
    </div>
    <div className="references-entry-row">
      <OutlineItem
        item={t.entry}
        parentBlockId={t.entry.placement.parentId ?? ""}
        grandparentBlockId={null}
        siblings={[]}
        selfIndex={0}
        ancestorIds={t.entry.ancestors.map((a) => a.blockId)}
        onHoist={openLink}
        disableMorph
        decorationOverrides={{
          ...listingRow({ editors: false }),
          hoistable: false,
          // Its rows, and nothing else under it: what you are
          // deleting, read-only as the entry is.
          belowSlots: ["children"],
        }}
        menuExtras={[
          {
            label: "Restore",
            onSelect: () => void restore(present(t.ids[0])),
          },
          {
            label: "Delete for good…",
            onSelect: () => { askAbout(t) },
          },
        ]}
      />
    </div>
  </div>
  );

  return (
    <div className="trash-view" ref={viewRef}>
      <div className="trash-header">
        <div className="section-title">Trash</div>
        {held.length > 0 && (
          <Button
            onClick={() => { setAsking({ ids: [], all: true, label: "" }) }}
          >
            Empty trash
          </Button>
        )}
      </div>
      {held.loaded && held.length === 0 && (
        <EmptyState size="list" className="trash-empty">The Trash is empty. Nodes you delete wait here.</EmptyState>
      )}
      {/* The rows need an outline's providers; children start folded. */}
      <OutlinerShell
        collapseStorageKey={null}
        defaultCollapsed
        readOnly
        className="outliner trash-outline"
      >
        <ExpansionDepthBoundary>
          {/* The entries held, in order, for the shell's visible-rows model. */}
          <RowList rank={[RANK.children]} keys={entries.map((t) => t.entry.placement.id)} />
          <RowWindow
            count={held.length}
            keyAt={(i) => held.at(i)?.entry.placement.id ?? `gap:${i}`}
            indexOfKey={(key) => held.held.find(([, t]) => t.entry.placement.id === key)?.[0] ?? -1}
            indexOfBlock={(blockId) => held.held.find(([, t]) => t.entry.block.id === blockId)?.[0] ?? -1}
            onShown={(lo, hi) => { held.want(lo - READ_PAST_VIEW, hi + READ_PAST_VIEW) }}
            render={(i) => {
              const t = held.at(i);
              return t === undefined ? <div className="outline-window-gap" /> : renderEntry(t, i === 0 ? undefined : held.at(i - 1));
            }}
          />
        </ExpansionDepthBoundary>
      </OutlinerShell>
      {asking !== null && (
        <ConfirmDialog
          title={
            asking.all
              ? "Empty the Trash?"
              : asking.ids.length === 1
                ? `Delete “${asking.label}” for good?`
                : `Delete ${asking.ids.length.toLocaleString("en")} copies of “${asking.label}” for good?`
          }
          body={
            <p>
              {asking.all
                ? "Everything in the Trash is deleted for good. Undo can’t bring it back. History keeps every earlier version of your notes."
                : asking.ids.length === 1
                  ? "It is deleted for good, with whatever only it holds. Undo can’t bring it back. History keeps every earlier version of your notes."
                  : "They are deleted for good, with whatever only they hold. Undo can’t bring them back. History keeps every earlier version of your notes."}
            </p>
          }
          confirmLabel={asking.all ? "Empty trash" : "Delete for good"}
          destructive
          onConfirm={() => void gone()}
          onCancel={() => { setAsking(null) }}
        />
      )}
    </div>
  );
}
