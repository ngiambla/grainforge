// The parts model: a small network GrainForge trains (scripts/parts/train.ts)
// on top of SigLIP image embeddings. From one photo it answers every question
// in parts-schema.ts: the kind, what carries the piece, the leg style,
// drawers, doors, shelves, arms, back and so on.
//
// Each question has a linear layer that starts out as SigLIP's own zero-shot
// prompts (so a kind with no training photos still works as before) and is
// then trained on real catalog photos, plus a shared hidden layer that adds
// what the prompts miss. Weights ship as a small JSON file (8-bit, about
// 0.5 MB) next to the app. Only `import type` here, so the training script
// can run this file directly with Node.

import type { HeadName, PartsPrediction } from './parts-schema';

/** A matrix stored as 8-bit integers with one scale per row, base64. */
export interface QuantMatrix {
  rows: number;
  cols: number;
  scales: number[];
  q: string;
}

export interface PartsModelFile {
  format: 'grainforge-parts-model';
  version: 1;
  /** The image encoder whose embeddings this was trained on. */
  encoder: string;
  dims: number;
  hidden: number;
  /** Temperature on the prompt-initialised linear layer. */
  temperature: number;
  U: QuantMatrix;
  c: number[];
  heads: Record<HeadName, { answers: string[]; W: QuantMatrix; V: QuantMatrix; b: number[] }>;
  /** How it was trained and how it scored; shown in docs, not used at run time. */
  meta?: Record<string, unknown>;
}

/** Dense row-major matrix. */
export interface Matrix {
  rows: number;
  cols: number;
  data: Float32Array;
}

export interface PartsWeights {
  dims: number;
  hidden: number;
  temperature: number;
  U: Matrix;
  c: Float32Array;
  heads: { name: HeadName; answers: string[]; W: Matrix; V: Matrix; b: Float32Array }[];
}

function fromBase64(s: string): Int8Array {
  if (typeof atob === 'function') {
    const bin = atob(s);
    const out = new Int8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = (bin.charCodeAt(i) << 24) >> 24;
    return out;
  }
  const buf = (globalThis as unknown as { Buffer: { from(s: string, e: string): Uint8Array } }).Buffer.from(s, 'base64');
  return new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function toBase64(q: Int8Array): string {
  const bytes = new Uint8Array(q.buffer, q.byteOffset, q.byteLength);
  if (typeof btoa === 'function') {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  return (globalThis as unknown as { Buffer: { from(b: Uint8Array): { toString(e: string): string } } }).Buffer.from(bytes).toString('base64');
}

export function quantize(m: Matrix): QuantMatrix {
  const q = new Int8Array(m.rows * m.cols);
  const scales: number[] = [];
  for (let r = 0; r < m.rows; r++) {
    let max = 0;
    for (let k = 0; k < m.cols; k++) max = Math.max(max, Math.abs(m.data[r * m.cols + k]!));
    const s = max / 127 || 1;
    scales.push(s);
    for (let k = 0; k < m.cols; k++) q[r * m.cols + k] = Math.round(m.data[r * m.cols + k]! / s);
  }
  return { rows: m.rows, cols: m.cols, scales, q: toBase64(q) };
}

export function dequantize(m: QuantMatrix): Matrix {
  const q = fromBase64(m.q);
  const data = new Float32Array(m.rows * m.cols);
  for (let r = 0; r < m.rows; r++) for (let k = 0; k < m.cols; k++) data[r * m.cols + k] = q[r * m.cols + k]! * m.scales[r]!;
  return { rows: m.rows, cols: m.cols, data };
}

export function loadWeights(file: PartsModelFile): PartsWeights {
  return {
    dims: file.dims,
    hidden: file.hidden,
    temperature: file.temperature,
    U: dequantize(file.U),
    c: Float32Array.from(file.c),
    heads: (Object.keys(file.heads) as HeadName[]).map((name) => {
      const h = file.heads[name];
      return { name, answers: h.answers, W: dequantize(h.W), V: dequantize(h.V), b: Float32Array.from(h.b) };
    }),
  };
}

/** y = M·x */
export function matVec(m: Matrix, x: ArrayLike<number>, out = new Float32Array(m.rows)): Float32Array {
  for (let r = 0; r < m.rows; r++) {
    let s = 0;
    const o = r * m.cols;
    for (let k = 0; k < m.cols; k++) s += m.data[o + k]! * x[k]!;
    out[r] = s;
  }
  return out;
}

export function softmax(logits: ArrayLike<number>): Float32Array {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) max = Math.max(max, logits[i]!);
  const out = new Float32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) sum += out[i] = Math.exp(logits[i]! - max);
  for (let i = 0; i < out.length; i++) out[i]! /= sum;
  return out;
}

/** Hidden activations, shared by every question. */
export function hiddenOf(w: PartsWeights, x: ArrayLike<number>): Float32Array {
  const h = matVec(w.U, x);
  for (let i = 0; i < h.length; i++) h[i] = Math.max(0, h[i]! + w.c[i]!);
  return h;
}

/** Raw scores for one question. */
export function headLogits(w: PartsWeights, head: PartsWeights['heads'][number], x: ArrayLike<number>, h: ArrayLike<number>): Float32Array {
  const z = matVec(head.W, x);
  const v = matVec(head.V, h);
  for (let i = 0; i < z.length; i++) z[i] = w.temperature * z[i]! + v[i]! + head.b[i]!;
  return z;
}

/** Answers to every question for one L2-normalised image embedding. */
export function predictParts(w: PartsWeights, embedding: ArrayLike<number>): PartsPrediction {
  const h = hiddenOf(w, embedding);
  const out = {} as PartsPrediction;
  for (const head of w.heads) {
    const p = softmax(headLogits(w, head, embedding, h));
    out[head.name] = Object.fromEntries(head.answers.map((a, i) => [a, p[i]!]));
  }
  return out;
}

/** Several photos of one piece: average what each photo says. */
export function combinePredictions(preds: PartsPrediction[]): PartsPrediction | null {
  if (!preds.length) return null;
  const out = {} as PartsPrediction;
  for (const name of Object.keys(preds[0]!) as HeadName[]) {
    const sum: Record<string, number> = {};
    for (const p of preds) for (const [a, v] of Object.entries(p[name])) sum[a] = (sum[a] ?? 0) + v / preds.length;
    out[name] = sum;
  }
  return out;
}

/** The most likely answer to a question, with its probability. */
export function topAnswer(p: Record<string, number>): { answer: string; p: number } {
  let best = { answer: '', p: -1 };
  for (const [answer, v] of Object.entries(p)) if (v > best.p) best = { answer, p: v };
  return best;
}
