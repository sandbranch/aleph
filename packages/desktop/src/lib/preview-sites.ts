import type { PreviewSettings } from '@aleph/shared'
import { forgetLinkPreview, setPreviewSite, setPreviewsOn } from './ipc.js'
import { changeWorkspaceSettings, useWorkspaceSetting, workspaceSettings } from './workspace-settings.js'

// Settings › Previews (MD3, docs/plans/media-figures.md;
// docs/plans/web-link-pill.md): whether a link gets its preview
// automatically as it lands, off until turned on, and each site's switch:
// the workspace's, in its settings, from the window's store of them and
// shared by every row and Settings › Previews, so a change anywhere shows
// everywhere: in this window, and in the others as the main process tells
// them. It adds previews; one that is there stays whatever it says.

export function usePreviews(): PreviewSettings {
  return useWorkspaceSetting('previews')
}

/** The settings as they stand now, for a handler that reads them as it runs. */
export function previewsNow(): PreviewSettings {
  return workspaceSettings().previews
}

/** A site's switch, or forgets it (`null`): it joins again with its next preview. */
export async function answerPreviewSite(site: string, answer: boolean | null): Promise<void> {
  const { previews } = workspaceSettings()
  const sites = { ...previews.sites }
  if (answer === null) delete sites[site]
  else sites[site] = answer
  await changeWorkspaceSettings({ previews: { ...previews, sites } }, () => setPreviewSite(site, answer))
}

/** A site a preview showed from, listed in Settings › Previews with its switch on. */
export function notePreviewSite(site: string): void {
  if (Object.hasOwn(workspaceSettings().previews.sites, site)) return
  void answerPreviewSite(site, true)
}

/**
 * A link's card taken off its row: the page read for it is forgotten, so the
 * phone's next snapshot draws no card for it either (backlog #1772).
 */
export function forgetCardPage(href: string): void {
  void forgetLinkPreview(href)
}

/** Settings › Previews' switch: previews added automatically, or by hand alone. */
export async function addPreviewsAutomatically(on: boolean): Promise<void> {
  const { previews } = workspaceSettings()
  await changeWorkspaceSettings({ previews: { ...previews, on } }, () => setPreviewsOn(on))
}
