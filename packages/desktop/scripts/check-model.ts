// Checks that the embedding model the build fetched still tells texts apart
// on this machine's CPU. A quantized file can look fine on one CPU and give
// every text nearly the same vector on another (macedotavares/aleph#3: the
// hub's int8 file, on x64 without VNNI), and nothing else in a build would
// notice. Five notes and four questions with one right answer each, in
// English and Portuguese, sharing no words with their answer; the semantic
// index's e2e spec asks the same. The installer and port workflows run it
// after fetch-model, on each runner's CPU.
//
//   pnpm exec tsx scripts/check-model.ts

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_MODEL, createOnnxEmbedder } from '@aleph/embeddings'

export const NOTES = [
  "i'm beat. off to bed",
  'Estou estoirado, hoje deito-me cedo',
  'Receita de bacalhau com natas',
  'Reunião com a Marenor sobre a loja online',
  'Marcar consulta no dentista',
] as const

/** Each question, and the notes (indexes into NOTES) that answer it. */
export const QUESTIONS: ReadonlyArray<readonly [string, readonly number[]]> = [
  ['tired', [0, 1]],
  ['cansado', [0, 1]],
  ['what to cook for dinner', [2]],
  ['appointment with the dentist', [4]],
]

/** Below this gap between a question's closest and farthest note, the model is giving every text the same vector: a working model spreads them 0.04 or more, the collapsed int8 file 0.001 or less. */
export const MIN_SPREAD = 0.01

/** What is wrong with a model that scored `scores[q][n]` (cosine of question q and note n); empty when nothing is. */
export function modelProblems(scores: ReadonlyArray<readonly number[]>): string[] {
  const problems: string[] = []
  for (const [q, [question, answers]] of QUESTIONS.entries()) {
    const row = scores[q] ?? []
    const spread = Math.max(...row) - Math.min(...row)
    if (!(spread >= MIN_SPREAD)) {
      problems.push(`"${question}": every note scores within ${spread.toFixed(3)} of the others, so the model can't tell them apart`)
      continue
    }
    const best = row.indexOf(Math.max(...row))
    if (!answers.includes(best)) problems.push(`"${question}": closest is "${NOTES[best] ?? '?'}", not "${NOTES[answers[0] ?? 0] ?? '?'}"`)
  }
  return problems
}

/** The cosine of two unit vectors, as the embedder gives them. */
const cosine = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0)

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = join(fileURLToPath(new URL('..', import.meta.url)), 'build', 'models', APP_MODEL.id)
  const embedder = await createOnnxEmbedder(APP_MODEL, dir)
  const notes = await embedder.embed([...NOTES], 'document')
  const questions = await embedder.embed(
    QUESTIONS.map(([q]) => q),
    'query',
  )
  await embedder.dispose()
  const scores = questions.map((q) => notes.map((n) => cosine(q, n)))
  const problems = modelProblems(scores)
  if (problems.length > 0) {
    console.error(`${APP_MODEL.id} on this CPU:\n  ${problems.join('\n  ')}`)
    process.exit(1)
  }
  console.log(`${APP_MODEL.id}: each question finds its note on this CPU`)
}
