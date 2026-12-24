// A web link card's picture shrunk for the phone, on a thread of its own
// (`link-pictures.ts`, backlog #1788): the picture decoded by Chromium, its
// middle cut at the card's proportions and drawn at 288 by 192 at most, as
// `link-picture-shrink.ts` says. No main thread decodes it: the window's
// stays with its frames, and the main process only writes the bytes.

import { answerAsk, shrinkInBrowser, type LinkPictureAsk } from './link-picture-shrink.js'

self.onmessage = (event: MessageEvent<LinkPictureAsk>) => {
  void answerAsk(event.data, shrinkInBrowser).then(([answer, transfer]) => {
    self.postMessage(answer, { transfer })
  })
}
