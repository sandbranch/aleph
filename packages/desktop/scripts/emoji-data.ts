// The emoji panel's data (docs/plans/emoji-panel.md): emojibase's emoji in
// six languages, joined at build time into the module the renderer reads
// as `virtual:aleph-emoji` (electron.vite.config.ts). Nothing is fetched
// at runtime. Each emoji keeps its name in every language for the panel to
// show, and its keywords' words cut by S5's rule once, here, so the search
// cuts no keyword at a key.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { EMOJI_LANGS, type EmojiData, type EmojiEntry, type EmojiLang } from '../../shared/src/types/emoji.js'
import { searchWords } from '../../shared/src/search-words.js'

interface Emojibase {
  hexcode: string
  emoji: string
  label: string
  group?: number
  version: number
  tags?: string[]
  skins?: Array<{ emoji: string; tone: number | number[] }>
}

interface Messages {
  groups: Array<{ key: string; message: string; order: number }>
  skinTones: Array<{ key: string; message: string }>
}

const COMPONENTS = 2

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The emojibase-data folder this build reads. */
function dataDir(): string {
  return dirname(createRequire(import.meta.url).resolve('emojibase-data/package.json'))
}

function read(lang: EmojiLang, file: string): unknown {
  return JSON.parse(readFileSync(join(dataDir(), lang, file), 'utf8'))
}

/** One emoji's entry: its labels and search words in every language, and its five skin tones when it has them. */
function emojiEntry(e: Emojibase, group: number, byLang: Record<EmojiLang, Map<string, Emojibase>>): EmojiEntry {
  const labels = EMOJI_LANGS.map((l) => capital(byLang[l].get(e.hexcode)?.label ?? e.label))
  const words = new Set<string>()
  for (const l of EMOJI_LANGS) for (const tag of byLang[l].get(e.hexcode)?.tags ?? []) for (const w of searchWords(tag)) words.add(w)
  const skins = e.skins
    ?.filter((s) => typeof s.tone === 'number')
    .sort((a, b) => (a.tone as number) - (b.tone as number))
    .map((s) => s.emoji)
  return skins?.length === 5 ? [e.emoji, group, e.version, labels, [...words].join(' '), skins] : [e.emoji, group, e.version, labels, [...words].join(' ')]
}

/** The six languages' data, joined. */
export function buildEmojiData(): EmojiData {
  const byLang = Object.fromEntries(EMOJI_LANGS.map((l) => [l, new Map((read(l, 'data.json') as Emojibase[]).map((e) => [e.hexcode, e]))])) as Record<
    EmojiLang,
    Map<string, Emojibase>
  >
  const emojis: EmojiEntry[] = []
  for (const e of byLang.en.values()) {
    if (e.group === undefined || e.group === COMPONENTS) continue
    emojis.push(emojiEntry(e, e.group, byLang))
  }
  const groups: string[] = []
  for (const g of (read('en', 'messages.json') as Messages).groups) groups[g.order] = g.order === COMPONENTS ? '' : capital(g.message)
  const tones = Object.fromEntries((read('en', 'messages.json') as Messages).skinTones.map((t) => [t.key, capital(t.message)])) as unknown as EmojiData['tones']
  return { groups, tones, emojis }
}

/** A Vite plugin serving the data as `virtual:aleph-emoji`, built once a build. */
export function emojiDataPlugin() {
  const id = 'virtual:aleph-emoji'
  const resolved = `\0${id}`
  return {
    name: 'aleph-emoji-data',
    resolveId: (source: string) => (source === id ? resolved : undefined),
    // JSON.parse of a string reads faster than the same object as a literal.
    // The watched file names emojibase-data as a package the build includes,
    // for its licence in the notices (third-party-notices.ts).
    load(this: { addWatchFile: (file: string) => void }, loaded: string) {
      if (loaded !== resolved) return undefined
      this.addWatchFile(join(dataDir(), 'package.json'))
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(buildEmojiData()))})`
    },
  }
}
