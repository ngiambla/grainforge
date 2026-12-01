// Embed every training photo with the same SigLIP model the app runs in the
// browser (Xenova/siglip-base-patch16-224, 8-bit), plus the zero-shot prompts
// for every kind and structure answer. The parts model is trained on these.
//
//   node scripts/parts/embed.ts [--data=bench-data/parts] [--threads=4]
//
// Needs network access to huggingface.co (the first run downloads ~200 MB).
// Output, next to labels.json:
//   image-embeddings.bin   float32, one 768-vector per photo, L2-normalised
//   image-embeddings.json  the photo ids, in the same order
//   text-embeddings.json   { prompt: vector } for every prompt

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AutoProcessor, AutoTokenizer, RawImage, SiglipTextModel, SiglipVisionModel, type Tensor } from '@huggingface/transformers';
import { allPrompts } from '../../src/vision/parts-schema.ts';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const DATA = args.data ?? 'bench-data/parts';
const MODEL = 'Xenova/siglip-base-patch16-224';
const BATCH = 16;

const normalise = (v: Float32Array) => {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
};
const rows = (t: Tensor) => {
  const [n, d] = t.dims as [number, number];
  const data = t.data as Float32Array;
  return Array.from({ length: n }, (_, i) => data.slice(i * d, (i + 1) * d));
};

const opts = { dtype: 'q8' as const, device: 'cpu' as const };

const labels = JSON.parse(await readFile(join(DATA, 'labels.json'), 'utf8')) as { items: { images: { id: string; file: string }[] }[] };

// Text first: small, and lets a failed download show up early.
const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
const textModel = await SiglipTextModel.from_pretrained(MODEL, opts);
const prompts = allPrompts();
const text: Record<string, number[]> = {};
for (let i = 0; i < prompts.length; i += BATCH) {
  const chunk = prompts.slice(i, i + BATCH);
  const tokens = tokenizer(chunk, { padding: 'max_length', truncation: true });
  const out = await (textModel as unknown as (x: object) => Promise<Record<string, Tensor>>)(tokens);
  rows(out.pooler_output!).forEach((v, j) => (text[chunk[j]!] = Array.from(normalise(v))));
}
await writeFile(join(DATA, 'text-embeddings.json'), JSON.stringify(text));
console.log(`Embedded ${prompts.length} prompts.`);

const vision = (await SiglipVisionModel.from_pretrained(MODEL, opts)) as unknown as (x: object) => Promise<Record<string, Tensor>>;
const processor = (await AutoProcessor.from_pretrained(MODEL)) as unknown as (img: RawImage | RawImage[]) => Promise<Record<string, Tensor>>;

const photos = [...new Map(labels.items.flatMap((i) => i.images).map((p) => [p.id, p])).values()].filter((p) => existsSync(join(DATA, p.file)));
const D = 768;
// Keep what an earlier run embedded; only new photos go through the model.
const known = new Map<string, Float32Array>();
if (existsSync(join(DATA, 'image-embeddings.json'))) {
  const ids = JSON.parse(await readFile(join(DATA, 'image-embeddings.json'), 'utf8')) as string[];
  const buf = await readFile(join(DATA, 'image-embeddings.bin'));
  const old = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  ids.forEach((id, i) => known.set(id, old.slice(i * D, i * D + D)));
}
const todo = photos.filter((p) => !known.has(p.id));
console.log(`${photos.length} photos, ${todo.length} to embed.`);
const start = Date.now();
for (let i = 0; i < todo.length; i += BATCH) {
  const chunk = todo.slice(i, i + BATCH);
  const images = await Promise.all(chunk.map((p) => RawImage.read(join(DATA, p.file))));
  const inputs = await processor(images);
  const emb = rows((await vision(inputs)).pooler_output!);
  emb.forEach((v, j) => known.set(chunk[j]!.id, normalise(v)));
  if ((i / BATCH) % 20 === 0) {
    const done = i + chunk.length;
    const rate = done / ((Date.now() - start) / 1000);
    console.log(`${done}/${todo.length} photos, ${rate.toFixed(1)}/s, ~${Math.round((todo.length - done) / rate / 60)} min left`);
  }
}
const out = new Float32Array(photos.length * D);
photos.forEach((p, i) => out.set(known.get(p.id)!, i * D));
await writeFile(join(DATA, 'image-embeddings.bin'), Buffer.from(out.buffer));
await writeFile(join(DATA, 'image-embeddings.json'), JSON.stringify(photos.map((p) => p.id)));
console.log(`Embedded ${todo.length} photos in ${Math.round((Date.now() - start) / 1000)} s.`);
