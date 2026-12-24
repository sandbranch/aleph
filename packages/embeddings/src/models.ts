// The candidates S1 evaluated (docs/plans/s1-semantic-evaluation.md), kept
// so the evaluation can rerun as better models come out. All MIT or Apache
// 2.0, the licences that keep Aleph free software. Pooling and prefixes come
// from each model's sentence-transformers config on the hub. Aleph ships
// `granite97m` (picked 2026-09-30): the only candidate but e5 whose
// tokenizer doesn't come from Gemma.

export type Pooling = 'mean' | 'cls'

export interface ModelSpec {
  /** Stored with the vectors: the model and the build of it. */
  id: string
  /** The repository the ONNX file comes from: on the Hugging Face hub, or on GitHub for a file Aleph makes (`macedotavares/aleph-models`). */
  repo: string
  /** The ONNX file, relative to the repository. */
  onnxFile: string
  pooling: Pooling
  dimensions: number
  /** The model's window, in tokens, special tokens included. */
  maxTokens: number
  prefixes: { query: string; document: string }
  licence: 'MIT' | 'Apache-2.0'
}

/** Files every model needs beside its ONNX graph. */
export const TOKENIZER_FILES = ['tokenizer.json', 'tokenizer_config.json'] as const

export const MODELS = {
  e5Small: {
    id: 'multilingual-e5-small@int8',
    repo: 'Xenova/multilingual-e5-small',
    onnxFile: 'onnx/model_quantized.onnx',
    pooling: 'mean',
    dimensions: 384,
    maxTokens: 512,
    prefixes: { query: 'query: ', document: 'passage: ' },
    licence: 'MIT',
  },
  bekko: {
    id: 'bekko-embedding-v1-a8m',
    repo: 'hotchpotch/bekko-embedding-v1-a8m',
    onnxFile: 'onnx/model.onnx',
    pooling: 'mean',
    dimensions: 384,
    maxTokens: 8192,
    prefixes: { query: '', document: '' },
    licence: 'MIT',
  },
  // Its weights quantized alone, activations float (8-bit matrices, a 4-bit
  // embedding table): the hub's int8 file gives every text nearly the same
  // vector on x64 CPUs without VNNI (macedotavares/aleph#3). Made from the
  // hub's onnx/model.onnx by packages/desktop/scripts/quantize-model.py;
  // fetch-model.mjs gets it from a release of the repository below, and the
  // tokenizer from the hub's.
  granite97m: {
    id: 'granite-embedding-97m-multilingual-r2@w8e4',
    repo: 'macedotavares/aleph-models',
    onnxFile: 'onnx/model_w8e4.onnx',
    pooling: 'cls',
    dimensions: 384,
    maxTokens: 32768,
    prefixes: { query: '', document: '' },
    licence: 'Apache-2.0',
  },
  granite311m: {
    id: 'granite-embedding-311m-multilingual-r2@int8',
    repo: 'onnx-community/granite-embedding-311m-multilingual-r2-ONNX',
    onnxFile: 'onnx/model_quantized.onnx',
    pooling: 'cls',
    dimensions: 768,
    maxTokens: 32768,
    prefixes: { query: '', document: '' },
    licence: 'Apache-2.0',
  },
} as const satisfies Record<string, ModelSpec>

export type ModelKey = keyof typeof MODELS

/** The model the app ships and its semantic index runs. */
export const APP_MODEL: ModelSpec = MODELS.granite97m
