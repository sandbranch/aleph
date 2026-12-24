import { useTypewriterScroll } from '../hooks/useTypewriterScroll.js'
import { useWritingDim } from '../hooks/useWritingDim.js'
import { useWritingModeCommand } from '../hooks/useWritingModeCommand.js'
import '../styles/writing-mode.css'

/** Writing mode's command (the palette, the menu, Escape), its typewriter scroll and its dimming, read from the hooks they need: within the providers they stand in. */
export function WritingModeActions() {
  useWritingModeCommand()
  useTypewriterScroll()
  useWritingDim()
  return null
}
