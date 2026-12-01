// Train the parts model on the SigLIP embeddings from embed.ts, score it
// against zero-shot SigLIP on products it never saw, and write the weights
// the app loads (public/models/parts-model.json) and a report.
//
//   node scripts/parts/train.ts [--data=bench-data/parts] [--epochs=40] [--hidden=256]
//
// Plain TypeScript, no ML framework: a linear layer per question started
// from SigLIP's prompt embeddings, plus one shared hidden layer, trained with
// Adam on cross-entropy. Unknown answers (the listing didn't say) are skipped.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import {
  ANSWER_PROMPTS, asks, HEAD_NAMES, HEADS, KIND_INFO, KINDS, zeroShotPrompt,
  type FurnitureKind, type HeadName,
} from '../../src/vision/parts-schema.ts';
import {
  loadWeights, predictParts, quantize, softmax, type Matrix, type PartsModelFile, type PartsWeights,
} from '../../src/vision/parts-model.ts';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const DATA = args.data ?? 'bench-data/parts';
const EPOCHS = Number(args.epochs ?? 40);
const HIDDEN = Number(args.hidden ?? 256);
const LR = Number(args.lr ?? 1e-3);
const BATCH = 64;
const TEMP = 50; // logits = TEMP * (W x) + ...; zero-shot SigLIP similarities are about ±0.1
const PULL = Number(args.pull ?? 1); // keeps each W near its prompt embeddings
const DECAY = Number(args.decay ?? 1e-4);
const OUT = args.out ?? 'public/models/parts-model.json';
const REPORT = args.report ?? 'docs/parts-model-report.md';
const D = 768;

type Item = { id: string; kind: FurnitureKind; name: string; group: string; split: 'train' | 'test'; labels: Partial<Record<HeadName, string>>; images: { id: string }[] };
const labels = JSON.parse(await readFile(join(DATA, 'labels.json'), 'utf8')) as { items: Item[]; credit: string; license: string };
const ids = JSON.parse(await readFile(join(DATA, 'image-embeddings.json'), 'utf8')) as string[];
const raw = await readFile(join(DATA, 'image-embeddings.bin'));
const all = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const index = new Map(ids.map((id, i) => [id, i]));
const emb = (photoId: string) => all.subarray(index.get(photoId)! * D, index.get(photoId)! * D + D);
const text = JSON.parse(await readFile(join(DATA, 'text-embeddings.json'), 'utf8')) as Record<string, number[]>;

const items = labels.items.map((i) => ({ ...i, images: i.images.filter((p) => index.has(p.id)) })).filter((i) => i.images.length);
// A tenth of the training products is held back to pick the best epoch.
const isVal = (i: Item) => parseInt(createHash('sha1').update(`val:${i.group}`).digest('hex').slice(0, 8), 16) % 10 === 0;
const train = items.filter((i) => i.split === 'train' && !isVal(i));
const val = items.filter((i) => i.split === 'train' && isVal(i));
const test = items.filter((i) => i.split === 'test');
console.log(`Listings: ${train.length} train, ${val.length} validation, ${test.length} test.`);

// ---------- the zero-shot start ----------

const norm = (v: Float32Array) => {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
};
const meanOf = (prompts: string[]) => {
  const v = new Float32Array(D);
  for (const p of prompts) {
    const t = text[zeroShotPrompt(p)];
    if (!t) throw new Error(`No embedding for prompt "${p}". Run embed.ts again.`);
    for (let i = 0; i < D; i++) v[i]! += t[i]!;
  }
  return norm(v);
};
const answersOf = (h: HeadName) => HEADS[h] as readonly string[];
function promptMatrix(h: HeadName): Matrix {
  const answers = answersOf(h);
  const data = new Float32Array(answers.length * D);
  answers.forEach((a, r) => {
    const prompts = h === 'kind' ? KIND_INFO[a as FurnitureKind].prompts : [(ANSWER_PROMPTS as Record<string, Record<string, string>>)[h]![a]!];
    data.set(meanOf(prompts), r * D);
  });
  return { rows: answers.length, cols: D, data };
}

/**
 * Zero-shot SigLIP the way the app has used it: each answer's best prompt,
 * softmax at scale 100.
 */
function zeroShot(x: Float32Array): Record<HeadName, Float32Array> {
  const out = {} as Record<HeadName, Float32Array>;
  for (const h of HEAD_NAMES) {
    const sims = answersOf(h).map((a) => {
      const prompts = h === 'kind' ? KIND_INFO[a as FurnitureKind].prompts : [(ANSWER_PROMPTS as Record<string, Record<string, string>>)[h]![a]!];
      return Math.max(...prompts.map((p) => text[zeroShotPrompt(p)]!.reduce((s, t, i) => s + t * x[i]!, 0)));
    });
    out[h] = softmax(sims.map((s) => 100 * s));
  }
  return out;
}

// ---------- model and training ----------

type Head = { name: HeadName; answers: readonly string[]; W: Matrix; W0: Float32Array; V: Matrix; b: Float32Array; weight: Float32Array };
const rand = (() => {
  let s = 12345;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
})();
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

const U: Matrix = { rows: HIDDEN, cols: D, data: Float32Array.from({ length: HIDDEN * D }, () => gauss() * Math.sqrt(2 / D)) };
const c = new Float32Array(HIDDEN);
const heads: Head[] = HEAD_NAMES.map((name) => {
  const W = promptMatrix(name);
  const answers = answersOf(name);
  // Rarer answers weigh more (inverse square root of their frequency).
  const counts = answers.map((a) => train.filter((i) => i.labels[name] === a).length);
  const total = counts.reduce((s, n) => s + n, 0) || 1;
  const weight = Float32Array.from(counts, (n) => (n ? Math.min(5, Math.sqrt(total / answers.length / n)) : 0));
  return { name, answers, W, W0: W.data.slice(), V: { rows: answers.length, cols: HIDDEN, data: new Float32Array(answers.length * HIDDEN) }, b: new Float32Array(answers.length), weight };
});

/** Training examples: one per photo, with its listing's labels. */
const examples = (list: Item[]) => list.flatMap((i) => i.images.map((p) => ({ x: emb(p.id), item: i })));
const trainEx = examples(train);

// Adam state for every parameter array.
const params: Float32Array[] = [U.data, c, ...heads.flatMap((h) => [h.W.data, h.V.data, h.b])];
const m1 = params.map((p) => new Float32Array(p.length));
const m2 = params.map((p) => new Float32Array(p.length));
const grads = params.map((p) => new Float32Array(p.length));
let step = 0;

function asWeights(): PartsWeights {
  return { dims: D, hidden: HIDDEN, temperature: TEMP, U, c, heads: heads.map((h) => ({ name: h.name, answers: [...h.answers], W: h.W, V: h.V, b: h.b })) };
}

function trainEpoch(lr: number) {
  const order = trainEx.map((_, i) => i).sort(() => rand() - 0.5);
  const [gU, gc] = [grads[0]!, grads[1]!];
  const hpre = new Float32Array(HIDDEN);
  const hact = new Float32Array(HIDDEN);
  const dh = new Float32Array(HIDDEN);
  let loss = 0, n = 0;
  for (let start = 0; start < order.length; start += BATCH) {
    for (const g of grads) g.fill(0);
    const batch = order.slice(start, start + BATCH);
    for (const e of batch) {
      const { x, item } = trainEx[e]!;
      for (let j = 0; j < HIDDEN; j++) {
        let s = c[j]!;
        const o = j * D;
        for (let k = 0; k < D; k++) s += U.data[o + k]! * x[k]!;
        hpre[j] = s;
        hact[j] = s > 0 ? s : 0;
      }
      dh.fill(0);
      heads.forEach((h, hi) => {
        const answer = item.labels[h.name];
        if (answer === undefined || !asks(h.name, item.kind)) return;
        const y = h.answers.indexOf(answer);
        const w = h.weight[y]!;
        if (y < 0 || !w) return;
        const A = h.answers.length;
        const z = new Float32Array(A);
        for (let r = 0; r < A; r++) {
          let sx = 0, sh = 0;
          for (let k = 0; k < D; k++) sx += h.W.data[r * D + k]! * x[k]!;
          for (let k = 0; k < HIDDEN; k++) sh += h.V.data[r * HIDDEN + k]! * hact[k]!;
          z[r] = TEMP * sx + sh + h.b[r]!;
        }
        const p = softmax(z);
        loss += -Math.log(p[y]! + 1e-9) * w;
        n += w;
        const [gW, gV, gb] = [grads[2 + hi * 3]!, grads[3 + hi * 3]!, grads[4 + hi * 3]!];
        for (let r = 0; r < A; r++) {
          const d = (p[r]! - (r === y ? 1 : 0)) * w;
          gb[r]! += d;
          for (let k = 0; k < D; k++) gW[r * D + k]! += d * TEMP * x[k]!;
          for (let k = 0; k < HIDDEN; k++) {
            gV[r * HIDDEN + k]! += d * hact[k]!;
            dh[k]! += d * h.V.data[r * HIDDEN + k]!;
          }
        }
      });
      for (let j = 0; j < HIDDEN; j++) {
        if (hpre[j]! <= 0 || !dh[j]) continue;
        gc[j]! += dh[j]!;
        const o = j * D;
        for (let k = 0; k < D; k++) gU[o + k]! += dh[j]! * x[k]!;
      }
    }
    // Regularise: W towards its prompts, everything else towards zero.
    heads.forEach((h, hi) => {
      const gW = grads[2 + hi * 3]!;
      for (let i = 0; i < gW.length; i++) gW[i]! += PULL * batch.length * (h.W.data[i]! - h.W0[i]!);
      const gV = grads[3 + hi * 3]!;
      for (let i = 0; i < gV.length; i++) gV[i]! += DECAY * batch.length * h.V.data[i]!;
    });
    for (let i = 0; i < gU.length; i++) gU[i]! += DECAY * batch.length * U.data[i]!;
    // Adam.
    step++;
    const b1 = 0.9, b2 = 0.999;
    params.forEach((p, pi) => {
      const g = grads[pi]!, a = m1[pi]!, v = m2[pi]!;
      // The prompt layer moves slowly: it starts somewhere good.
      const rate = pi >= 2 && (pi - 2) % 3 === 0 ? lr * 0.02 : lr;
      for (let i = 0; i < p.length; i++) {
        const gi = g[i]! / batch.length;
        a[i] = b1 * a[i]! + (1 - b1) * gi;
        v[i] = b2 * v[i]! + (1 - b2) * gi * gi;
        p[i]! -= (rate * (a[i]! / (1 - b1 ** step))) / (Math.sqrt(v[i]! / (1 - b2 ** step)) + 1e-8);
      }
    });
  }
  return loss / Math.max(1, n);
}

// ---------- scoring ----------

type Predictor = (x: Float32Array) => Record<HeadName, ArrayLike<number>>;
const trained = (w: PartsWeights): Predictor => (x) => {
  const p = predictParts(w, x);
  return Object.fromEntries(HEAD_NAMES.map((h) => [h, answersOf(h).map((a) => p[h][a]!)])) as Record<HeadName, ArrayLike<number>>;
};
const argmax = (p: ArrayLike<number>) => {
  let best = 0;
  for (let i = 1; i < p.length; i++) if (p[i]! > p[best]!) best = i;
  return best;
};

interface Score { right: number; total: number; top3: number; near: number; byAnswer?: Record<number, { right: number; total: number }> }
/** Listing-level answers: the photos' probabilities averaged, like the app does. */
function score(list: Item[], predict: Predictor, photos: 'all' | 'first' = 'all') {
  const out = {} as Record<HeadName, Score>;
  const perKind: Record<string, Score> = {};
  for (const h of HEAD_NAMES) out[h] = { right: 0, total: 0, top3: 0, near: 0 };
  for (const item of list) {
    const imgs = photos === 'first' ? item.images.slice(0, 1) : item.images;
    const preds = imgs.map((p) => predict(emb(p.id)));
    for (const h of HEAD_NAMES) {
      const answer = item.labels[h];
      if (answer === undefined || !asks(h, item.kind)) continue;
      const answers = answersOf(h);
      const avg = answers.map((_, i) => preds.reduce((s, p) => s + p[h][i]!, 0) / preds.length);
      const y = answers.indexOf(answer);
      const best = argmax(avg);
      const rank = [...avg].sort((a, b) => b - a).indexOf(avg[y]!);
      const s = out[h];
      s.total++;
      if (best === y) s.right++;
      if (rank < 3) s.top3++;
      if (Math.abs(best - y) <= 1) s.near++;
      const a = ((s.byAnswer ??= {})[y] ??= { right: 0, total: 0 });
      a.total++;
      if (best === y) a.right++;
      if (h === 'kind') {
        const k = (perKind[item.kind] ??= { right: 0, total: 0, top3: 0, near: 0 });
        k.total++;
        if (best === y) k.right++;
      }
    }
  }
  return { heads: out, perKind };
}
const pct = (s: { right: number; total: number }) => (s.total ? (100 * s.right) / s.total : NaN);
/** Mean of the per-answer hit rates: always saying "no drawers" scores low here. */
const balanced = (s: Score) => {
  const xs = Object.values(s.byAnswer ?? {}).map((a) => a.right / a.total);
  return xs.length ? (100 * xs.reduce((a, b) => a + b, 0)) / xs.length : NaN;
};
const meanBal = (r: ReturnType<typeof score>) => {
  const xs = HEAD_NAMES.map((h) => balanced(r.heads[h])).filter((v) => !Number.isNaN(v));
  return xs.reduce((a, b) => a + b, 0) / xs.length;
};
const meanAcc = (r: ReturnType<typeof score>) => {
  const xs = HEAD_NAMES.map((h) => pct(r.heads[h])).filter((v) => !Number.isNaN(v));
  return xs.reduce((a, b) => a + b, 0) / xs.length;
};

// ---------- run ----------

const zs: Predictor = (x) => zeroShot(x);
const zsVal = score(val, zs);
console.log(`Zero-shot on validation: kind ${pct(zsVal.heads.kind).toFixed(1)}%, mean over questions ${meanAcc(zsVal).toFixed(1)}%`);

let best = { epoch: -1, acc: -Infinity, snapshot: [] as Float32Array[] };
for (let epoch = 1; epoch <= EPOCHS; epoch++) {
  const lr = LR * (epoch <= 2 ? epoch / 2 : 0.5 * (1 + Math.cos((Math.PI * (epoch - 1)) / EPOCHS)));
  const t0 = Date.now();
  const loss = trainEpoch(lr);
  const v = score(val, trained(asWeights()));
  // Pick on the mean over questions, with the kind counted twice.
  const acc = (meanBal(v) * HEAD_NAMES.length + pct(v.heads.kind)) / (HEAD_NAMES.length + 1);
  console.log(`epoch ${epoch}: loss ${loss.toFixed(3)}, val kind ${pct(v.heads.kind).toFixed(1)}%, mean ${meanAcc(v).toFixed(1)}%, balanced ${meanBal(v).toFixed(1)}% (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  if (acc > best.acc) best = { epoch, acc, snapshot: params.map((p) => p.slice()) };
}
params.forEach((p, i) => p.set(best.snapshot[i]!));
console.log(`Best epoch: ${best.epoch}`);

// Ship 8-bit weights, and score exactly what ships.
const file: PartsModelFile = {
  format: 'grainforge-parts-model',
  version: 1,
  encoder: 'Xenova/siglip-base-patch16-224 (q8), pooled output, L2-normalised',
  dims: D,
  hidden: HIDDEN,
  temperature: TEMP,
  U: quantize(U),
  c: Array.from(c, (v) => +v.toFixed(5)),
  heads: Object.fromEntries(heads.map((h) => [h.name, { answers: [...h.answers], W: quantize(h.W), V: quantize(h.V), b: Array.from(h.b, (v) => +v.toFixed(5)) }])) as PartsModelFile['heads'],
};
const shipped = loadWeights(file);
const results = {
  zeroShot: score(test, zs),
  trained: score(test, trained(shipped)),
  zeroShotFirst: score(test, zs, 'first'),
  trainedFirst: score(test, trained(shipped), 'first'),
};
// Always answering the most common training answer.
const majority: Predictor = (() => {
  const fixed = Object.fromEntries(HEAD_NAMES.map((h) => {
    const answers = answersOf(h);
    const counts = answers.map((a) => train.filter((i) => i.labels[h] === a).length);
    return [h, answers.map((_, i) => (i === argmax(counts) ? 1 : 0))];
  })) as Record<HeadName, number[]>;
  return () => fixed;
})();
const majorityScore = score(test, majority);

file.meta = {
  trained: new Date().toISOString().slice(0, 10),
  data: `${labels.credit} ${labels.license}`,
  listings: { train: train.length, validation: val.length, test: test.length },
  photos: trainEx.length,
  bestEpoch: best.epoch,
  test: Object.fromEntries(HEAD_NAMES.map((h) => [h, { zeroShot: +pct(results.zeroShot.heads[h]).toFixed(1), trained: +pct(results.trained.heads[h]).toFixed(1), zeroShotBalanced: +balanced(results.zeroShot.heads[h]).toFixed(1), trainedBalanced: +balanced(results.trained.heads[h]).toFixed(1), n: results.trained.heads[h].total }])),
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(file));
const size = Buffer.byteLength(JSON.stringify(file));
console.log(`Wrote ${OUT} (${(size / 1e6).toFixed(2)} MB).`);

// ---------- report ----------

const OLD_KINDS = ['table', 'bench', 'stool', 'bookcase', 'cabinet', 'chair', 'bed', 'frame', 'rack', 'utensil'];
const oldSubset = test.filter((i) => OLD_KINDS.includes(i.kind));
const oldZs = score(oldSubset, zs).heads.kind;
const oldTr = score(oldSubset, trained(shipped)).heads.kind;
const f = (v: number) => (Number.isNaN(v) ? '–' : `${v.toFixed(1)}%`);
const lines: string[] = [
  '# Parts model: test report',
  '',
  `Trained ${file.meta.trained} by \`scripts/parts/train.ts\` on ${train.length} catalog listings (${trainEx.length} photos) from Amazon Berkeley Objects; ` +
    `${val.length} listings picked the best epoch (${best.epoch} of ${EPOCHS}). Scored on ${test.length} listings of products it never saw ` +
    '(every colour and size variant of a product is on the same side of the split). Labels come from each listing\'s own words, so they are ' +
    'noisy: a listing that never mentions its legs has no leg answer and is not scored on it.',
  '',
  'Each listing is scored once, with the probabilities of its photos (up to three) averaged, as the app does with several photos. ' +
    '"First photo" uses only the main catalog photo.',
  '',
  '| Question | Listings | Most common answer | Zero-shot SigLIP | **Parts model** | Zero-shot, first photo | Parts model, first photo |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...HEAD_NAMES.map((h) => `| ${h} | ${results.trained.heads[h].total} | ${f(pct(majorityScore.heads[h]))} | ${f(pct(results.zeroShot.heads[h]))} | **${f(pct(results.trained.heads[h]))}** | ${f(pct(results.zeroShotFirst.heads[h]))} | ${f(pct(results.trainedFirst.heads[h]))} |`),
  `| mean over questions | | ${f(meanAcc(majorityScore))} | ${f(meanAcc(results.zeroShot))} | **${f(meanAcc(results.trained))}** | ${f(meanAcc(results.zeroShotFirst))} | ${f(meanAcc(results.trainedFirst))} |`,
  '',
  `Kind, top 3: zero-shot ${f((100 * results.zeroShot.heads.kind.top3) / results.zeroShot.heads.kind.total)}, parts model ${f((100 * results.trained.heads.kind.top3) / results.trained.heads.kind.total)}. ` +
    `Counts within one (drawers, doors, shelves): ${(['drawers', 'doors', 'shelves'] as const).map((h) => `${h} ${f((100 * results.trained.heads[h].near) / results.trained.heads[h].total)}`).join(', ')}.`,
  '',
  `On the ${oldSubset.length} test listings of the ten kinds GrainForge knew before (now one of ${KINDS.length} to choose from): zero-shot ${f(pct(oldZs))}, parts model ${f(pct(oldTr))}.`,
  '',
  '## Balanced accuracy',
  '',
  'Most answers are lopsided (most furniture has no drawers), so plain accuracy flatters always giving the common answer. ' +
    'Balanced accuracy is the mean of the hit rates for each answer.',
  '',
  '| Question | Most common answer | Zero-shot SigLIP | **Parts model** |',
  '| --- | --- | --- | --- |',
  ...HEAD_NAMES.map((h) => `| ${h} | ${f(balanced(majorityScore.heads[h]))} | ${f(balanced(results.zeroShot.heads[h]))} | **${f(balanced(results.trained.heads[h]))}** |`),
  `| mean over questions | ${f(meanBal(majorityScore))} | ${f(meanBal(results.zeroShot))} | **${f(meanBal(results.trained))}** |`,
  '',
  '## Kind, per kind',
  '',
  '| Kind | Test listings | Zero-shot | Parts model |',
  '| --- | --- | --- | --- |',
  ...KINDS.map((k) => {
    const z = results.zeroShot.perKind[k], t = results.trained.perKind[k];
    return `| ${k} | ${t?.total ?? 0} | ${z ? f(pct(z)) : '–'} | ${t ? f(pct(t)) : '–'} |`;
  }),
  '',
  `Weights: \`${OUT}\`, ${(size / 1e6).toFixed(2)} MB (8-bit). Data: ${labels.credit} ${labels.license}.`,
  '',
];
await writeFile(REPORT, lines.join('\n'));
console.log(lines.join('\n'));
