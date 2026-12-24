import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { figureKindOf, type NoterPlace } from '@aleph/shared'
import { useEscapeLayer } from '../hooks/useEscapeLayer.js'
import { useZoomPan } from '../hooks/useZoomPan.js'
import { isQuickLookSpace } from '../lib/quick-look.js'
import { assetUrl } from '../lib/render-links.js'
import { Icon } from './Icon.js'
import { PdfViewer } from './PdfViewer.js'
import { ZoomControls } from './ZoomControls.js'
import { Button } from './buttons/Button.js'

// "Show full screen" (A2, docs/plans/attachments.md): the image over a
// frosted backdrop (D38), whole in the window, closed by Esc, its × or a
// click beside it. It zooms and pans (2026-11-17, `useZoomPan`): a pinch or
// Cmd with the wheel round the pointer, the bar's buttons, Cmd+= and Cmd+-;
// a double-click goes to 100% and back; a drag or the wheel pans. A plain
// portal, no focus machinery. A PDF opens whole in Aleph's own viewer in its
// place (MD2, docs/plans/media-figures.md), which takes its own keys and
// clicks. Opened by Space on a selected row (`useQuickLook`), Space closes
// either as Esc does.
interface AttachmentLightboxProps {
  path: string
  label: string
  /** The row whose file this is: a passage clipped from a PDF lands under it. */
  hostId: string
  /** A PDF opens there, scrolled to the place; with `passage`, the passage washed. */
  place?: NoterPlace | undefined
  passage?: string | undefined
  /** A passage was clipped under the host: its row shows its children. */
  onClipped?: (() => void) | undefined
  /** Opened by Space on a selected row (Quick Look, #146): Space closes it too. */
  spaceCloses?: boolean | undefined
  onClose: () => void
}

export function AttachmentLightbox({ path, label, hostId, place, passage, onClipped, spaceCloses = false, onClose }: AttachmentLightboxProps) {
  const isPdf = figureKindOf(path) === 'pdf'
  useEffect(() => {
    if (isPdf) return
    const onKey = (e: KeyboardEvent) => {
      if (spaceCloses && isQuickLookSpace(e)) {
        e.stopPropagation()
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose, isPdf, spaceCloses])

  if (isPdf) {
    return (
      <PdfViewer path={path} label={label} hostId={hostId} place={place} passage={passage} onClipped={onClipped} spaceCloses={spaceCloses} onClose={onClose} />
    )
  }
  return <ImageViewer path={path} label={label} onClose={onClose} />
}

/** An image, whole in the window, zoomed and panned (`useZoomPan`). */
function ImageViewer({ path, label, onClose }: { path: string; label: string; onClose: () => void }) {
  // Escape goes to the topmost overlay alone, through the stack: a dialog
  // opened over the image closes first.
  useEscapeLayer(onClose)
  const surface = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const zoom = useZoomPan(surface)
  const { image, view, setImage } = zoom
  // An image already decoded fires no load once it mounts.
  useLayoutEffect(() => {
    const el = img.current
    if (el !== null && el.complete && el.naturalWidth > 0) setImage({ width: el.naturalWidth, height: el.naturalHeight })
  }, [setImage])

  // The pointer says what a press does: beside the image it closes; on it, a
  // double-click zooms in from the fit and back out from anywhere else, and
  // an image past the window's edges drags.
  const imageCursor = zoom.canPan ? 'is-grab' : zoom.fitted ? 'is-zoom-in' : 'is-zoom-out'
  return createPortal(
    <div
      ref={surface}
      className={`attachment-lightbox attachment-lightbox--image${zoom.panning ? ' is-panning' : ''}`}
      role="dialog"
      aria-label={label}
      onPointerDown={zoom.onPointerDown}
      onPointerMove={zoom.onPointerMove}
      onPointerUp={zoom.onPointerUp}
      onPointerCancel={zoom.onPointerUp}
      onClick={(e) => {
        if (zoom.wasDrag()) return
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <img
        ref={img}
        className={`attachment-lightbox-image ${imageCursor}${zoom.animating ? ' is-animating' : ''}`}
        src={assetUrl(path)}
        alt={label}
        draggable={false}
        onLoad={(e) => {
          setImage({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })
        }}
        onDoubleClick={zoom.onDoubleClick}
        style={
          image !== null && view !== null
            ? { width: image.width * view.scale, height: image.height * view.scale, transform: `translate(${view.x}px, ${view.y}px)` }
            : { visibility: 'hidden' }
        }
      />
      <div className="overlay-surface attachment-lightbox-bar">
        <ZoomControls scale={view?.scale ?? null} onZoomOut={zoom.zoomOut} onZoomIn={zoom.zoomIn} onFit={zoom.fit} fitTitle="Fit the window" />
      </div>
      <Button variant="ghost" size="chrome" iconOnly className="attachment-lightbox-close titlebar-btn" aria-label="Close" title="Close" onClick={onClose}>
        <Icon name="dismiss" size={16} />
      </Button>
    </div>,
    document.body,
  )
}
