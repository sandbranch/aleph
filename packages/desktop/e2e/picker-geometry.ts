// What the specs of a picker read from its geometry (#1938): how far its last
// row ends above its bottom edge, and where the popover sits against a row.

import { present } from '@aleph/shared'
import type { Page } from '@playwright/test'

/** The popover's padding, `--space-4`: the least a list can end above the bottom edge. */
export const PICKER_PADDING = 8

/** The popover's box and the gap between its last row's bottom and its own, once the rows have settled. */
export async function pickerFit(page: Page) {
  await page.waitForTimeout(400)
  const popover = present(await page.locator('.picker-popover').boundingBox())
  const rows = await page.locator('.picker-popover .picker-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().bottom))
  const last = rows[rows.length - 1]
  return { popover, below: last === undefined ? NaN : popover.y + popover.height - last, rows: rows.length }
}
