import { printedOn } from '../../lib/identity-words.js'

// The recovery sheet on screen (docs/plans/n1-identity.md, 4.6, D14): the 24
// words in a numbered grid of four columns, read down each column (six rows, in the stylesheet). The words
// can't be selected, and no control copies them: a clipboard manager, or a
// clipboard shared between devices, would carry the key off the computer
// unseen. Print is the one way off the screen. While the sheet is on screen,
// `styles/print.css` prints it alone, under its title line and the date,
// which show on paper only.

export function RecoverySheet({ words, now = new Date() }: { words: readonly string[]; now?: Date }) {
  return (
    <div className="recovery-sheet">
      <div className="recovery-sheet-print-head">
        <div className="recovery-sheet-print-title">Aleph recovery sheet</div>
        <div className="recovery-sheet-print-date">{printedOn(now)}</div>
      </div>
      <ol className="recovery-sheet-grid" aria-label="Recovery sheet">
        {words.map((word, i) => (
          <li key={i} className="recovery-sheet-word">
            <span className="recovery-sheet-number">{i + 1}</span>
            <span className="recovery-sheet-text">{word}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
