// A PDF built in the spec, for the viewer and its clippings (MD2), and the
// viewer's clip as a person makes it.

import { expect, type Page } from '@playwright/test'
import { present } from '@aleph/shared'

/** A PDF of `pages`, each a list of lines of text drawn down the page, its offsets counted. */
export function pdfOf(pages: string[][]): Buffer {
  const objects: string[] = []
  const add = (body: string) => objects.push(body) - 1
  const catalog = add('')
  const pagesObj = add('')
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const pageIds: number[] = []
  for (const lines of pages) {
    const stream = lines.map((line, i) => `BT /F1 24 Tf 72 ${720 - i * 600} Td (${line}) Tj ET`).join('\n')
    const contents = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesObj + 1} 0 R /MediaBox [0 0 612 792] /Contents ${contents + 1} 0 R ` +
          `/Resources << /Font << /F1 ${font + 1} 0 R >> >> >>`,
      ),
    )
  }
  objects[catalog] = `<< /Type /Catalog /Pages ${pagesObj + 1} 0 R >>`
  objects[pagesObj] = `<< /Type /Pages /Kids [${pageIds.map(i => `${i + 1} 0 R`).join(' ')}] /Count ${pageIds.length} >>`
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog + 1} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** The text layer's span holding `text` on `pageNumber`, once drawn. */
export async function waitForText(page: Page, pageNumber: number, text: string) {
  const span = page.locator(`.pdf-viewer-pane .page[data-page-number="${pageNumber}"] .textLayer span`, { hasText: text }).first()
  await expect(span).toBeAttached({ timeout: 20_000 })
  return span
}

/**
 * Select the whole text of the span holding `text` by a range, which lands on
 * it whatever the font metrics. On screen, as text a person selects is: with
 * `scroll`, the span is scrolled to the pane's centre first.
 */
export async function selectText(page: Page, pageNumber: number, text: string, scroll = true) {
  await waitForText(page, pageNumber, text)
  await page.evaluate(
    ({ pageNumber, text, scroll }) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const spans = [...document.querySelectorAll<HTMLElement>(`.pdf-viewer-pane .page[data-page-number="${pageNumber}"] .textLayer span`)]
      const span = spans.find(s => s.textContent.includes(text))
      if (!span) throw new Error(`no span holding ${text}`)
      if (scroll) span.scrollIntoView({ block: 'center' })
      const range = document.createRange()
      range.selectNodeContents(span)
      const sel = inPage(window.getSelection())
      sel.removeAllRanges()
      sel.addRange(range)
    },
    { pageNumber, text, scroll },
  )
}

/**
 * Select the text layer's span holding `text` and clip it: by a drag of the
 * mouse across it when `drag` is set, which is what a person does and what
 * the outliner's row sweep once took for its own (2026-10-15); by a range
 * otherwise, which lands on the span's whole text whatever the font metrics.
 */
export async function clip(page: Page, pageNumber: number, text: string, drag = false) {
  const span = await waitForText(page, pageNumber, text)
  if (drag) {
    await span.scrollIntoViewIfNeeded()
    const box = present(await span.boundingBox())
    await page.mouse.move(box.x + 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 10 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim() ?? '')).toContain(text.slice(0, 12))
  } else {
    await selectText(page, pageNumber, text)
  }
  const button = page.locator('.pdf-clip-button')
  await expect(button).toBeVisible()
  await button.click()
  await expect(button).toHaveText(/Clipped/)
}
