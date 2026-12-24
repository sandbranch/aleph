#!/usr/bin/env node
// Fetch the embedding model semantic search ships (docs/plans/s2-semantic-index.md).
//
// The files are too large for git, so the build downloads them once per
// machine and checks each against the SHA-256 written here: the tokenizer
// from the Hugging Face hub, at a pinned revision, and the ONNX graph from a
// release of macedotavares/aleph-models. That graph is made from the hub's
// full-precision one by scripts/quantize-model.py, which says why, and
// which gives the same bytes on every run. They land in build/models/<model id>/
// (gitignored), which electron-builder copies into the app. A file that is
// already there and matches is left alone, so a build offline works once
// the model has been fetched.
//
// Keep in step with APP_MODEL in packages/embeddings/src/models.ts: the
// folder is its `id`, and the files are its `onnxFile` and the tokenizer's.

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const MODEL_ID = 'granite-embedding-97m-multilingual-r2@w8e4'
const HUB = 'https://huggingface.co/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/resolve/536a9f241cb3f02a9c5995a1e708c784bd274859'
const RELEASE = 'https://github.com/macedotavares/aleph-models/releases/download/granite-embedding-97m-multilingual-r2-w8e4'
const FILES = {
  'onnx/model_w8e4.onnx': {
    url: `${RELEASE}/granite-embedding-97m-multilingual-r2-w8e4.onnx`,
    sha256: 'd25dda0eaaf14c852ae86b3dc6e0348c26e7816b5ceddf163aa5b9acf491dfa4',
  },
  'tokenizer.json': {
    url: `${HUB}/tokenizer.json`,
    sha256: '51947676cae1f991fa51c6b9a24e14ee5460e5f0b9f692f13bb3159829d1592a',
  },
  'tokenizer_config.json': {
    url: `${HUB}/tokenizer_config.json`,
    sha256: '6ed69389e30a8ecabfce2f9ebcdf0c908b34056f24d994340f2f216521c057d5',
  },
}

const models = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'models')
const dest = join(models, MODEL_ID)

// electron-builder ships all of build/models: a model an earlier build
// fetched would ship beside this one.
for (const old of existsSync(models) ? readdirSync(models) : []) {
  if (old === MODEL_ID) continue
  console.log(`[fetch-model] removing ${old}, which the app no longer ships`)
  rmSync(join(models, old), { recursive: true, force: true })
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

for (const [file, { url, sha256: expected }] of Object.entries(FILES)) {
  const path = join(dest, file)
  if (existsSync(path) && (await sha256(path)) === expected) continue
  mkdirSync(dirname(path), { recursive: true })
  console.log(`[fetch-model] ${file}`)
  const res = await fetch(url)
  if (!res.ok || res.body === null) throw new Error(`${url}: HTTP ${res.status}`)
  await pipeline(Readable.fromWeb(res.body), createWriteStream(`${path}.part`))
  const actual = await sha256(`${path}.part`)
  if (actual !== expected) {
    rmSync(`${path}.part`)
    throw new Error(`${file}: SHA-256 ${actual}, expected ${expected}`)
  }
  renameSync(`${path}.part`, path)
}
console.log(`[fetch-model] ${MODEL_ID} ready in ${dest}`)
