// Build the parts model's training and test set from Amazon Berkeley Objects
// (ABO): real catalog photos, each listing labelled with a kind and with
// structure answers read from its own English text (name, bullet points,
// description, shape). Labels are weak: a listing that says "3-drawer
// dresser with tapered legs" gives drawers = 3 and legStyle = tapered; one
// that says nothing about legs leaves legStyle unknown, and the model is not
// trained on unknowns.
//
//   node scripts/parts/select.ts [--per-kind=450] [--images=3] [--out=bench-data/parts]
//
// ABO is CC BY 4.0 (https://amazon-berkeley-objects.s3.amazonaws.com/index.html).
// Photos go to a folder git ignores; labels.json keeps the attribution.

import { createReadStream, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { asks, countAnswer, KINDS, type FurnitureKind, type HeadName } from '../../src/vision/parts-schema.ts';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const PER_KIND = Number(args['per-kind'] ?? 450);
const IMAGES = Number(args.images ?? 3);
const OUT = args.out ?? 'bench-data/parts';
const DOWNLOAD = args.download !== 'no';
const BASE = 'https://amazon-berkeley-objects.s3.amazonaws.com';

type Rule = { types?: string[]; node?: RegExp; name?: RegExp; not?: RegExp };
const ANY_HOME = ['HOME', 'HOME_FURNITURE_AND_DECOR', 'OUTDOOR_LIVING', 'FURNITURE', 'HOME_BED_AND_BATH', 'OFFICE_PRODUCTS', 'KITCHEN', 'BABY_PRODUCT'];
const NOT_PARTS = /swatch|sample\b|knife|\bset of \d+ (knives|glasses|cups)|\bcovers?\b|slipcover|cushion\b|cushions\b|\bpads?\b|knob|handle|hinge|replacement|sticker|decal|mattress\b(?!.*frame)|sheet set|pillow(?!.*bench)|tablecloth|runner|\blamp\b|\bmat\b/i;

// Order matters: the first rule that matches decides the kind.
const RULES: [FurnitureKind, Rule][] = [
  ['nightstand', { name: /night ?stand|bedside (table|cabinet|chest)|night table/i }],
  ['tv-stand', { name: /\btv (stand|cabinet|console|unit|table)|media (console|cabinet|stand|center)|entertainment (center|centre|console|unit)/i }],
  ['shoe-rack', { name: /shoe (rack|bench|storage|cabinet|organi[sz]er|shelf|stand)/i, not: /over[- ]the[- ]door|pocket|hanging/i }],
  ['wardrobe', { name: /wardrobe|armoire/i, not: /bag|organi[sz]er|hanging|rail\b|garment rack|cover/i }],
  ['dresser', { types: ['DRESSER'] }],
  ['dresser', { name: /dresser|chest of drawers|drawer chest|tallboy|lowboy|\d[- ]drawer (chest|unit|cabinet|dresser)/i, not: /mirror|vanity|organi[sz]er|divider/i }],
  ['cart', { name: /bar cart|serving cart|kitchen (cart|island|trolley)|utility cart|rolling cart|tea cart|kitchen island/i }],
  ['wall-shelf', { name: /floating shelf|floating shelves|wall shel(f|ves)|wall[- ]mounted shel(f|ves)|wall[- ]mount shel|corner shelf|hanging shel/i, not: /closet|clothing/i }],
  ['rack', { name: /coat rack|hook rack|wall hooks?\b|peg rack|key holder|towel rack|wine rack|hall tree|coat stand|hat rack/i, not: /adhesive|over[- ]the[- ]door|tie rack|garment|metal/i }],
  ['frame', { name: /picture frame|photo frame|poster frame|mirror frame|collage frame/i, not: /digital|album/i }],
  ['utensil', { name: /wooden (spoon|spatula|spoons|utensil|ladle|turner)|cutting board|chopping board|serving board|charcuterie board|butcher block board/i, not: /plastic|silicone|nylon|stainless|set of \d+ (knives|bowls)|organi[sz]er|holder|rack|mat\b/i }],
  ['planter', { not: /bed frame|platform|headboard|plastic|ceramic|metal planter|fabric|grow bag/i, name: /planter box|wooden planter|raised (garden )?bed|plant stand|garden bed|cedar planter|flower box|window box/i}],
  ['chest', { name: /storage chest|blanket chest|hope chest|\btrunk\b|toy (box|chest)|wooden (storage )?box|storage trunk|keepsake box/i, not: /drawers|bed|car|tree|organi[sz]er|plastic|fabric/i }],
  ['bed', { types: ['HEADBOARD'], name: /\bbed\b/i, not: /headboard only/i }],
  ['headboard', { types: ['HEADBOARD'] }],
  ['headboard', { name: /headboard/i, not: /bed frame|platform bed|\bbed with/i }],
  ['bed', { types: ['BED', 'BED_FRAME'], name: /bed\b|bed frame|daybed|bunk|loft bed|trundle/i, not: /pet|dog|cat\b|tent|bedside|sheet|spread|skirt|rail guard|guard rail|air bed|sofa bed|futon/i }],
  ['bed', { name: /platform bed|bed frame|wooden bed|daybed|bunk bed|loft bed|canopy bed|sleigh bed|panel bed/i, not: /pet|dog|cat\b|tent|sheet|mattress only|foundation|box spring/i }],
  ['ottoman', { types: ['OTTOMAN'] }],
  ['ottoman', { name: /ottoman|footstool|foot stool|\bpouf|pouffe/i, not: /bed\b|storage bench/i }],
  ['sofa', { types: ['SOFA'], not: /bed\b|sleeper|futon mattress|sectional cover/i }],
  ['sofa', { name: /\bsofa\b|\bcouch\b|loveseat|love seat|settee|chaise lounge|chaise longue/i, not: /table|bed\b|sleeper/i }],
  ['bench', { name: /\bbench\b/i, not: /fitness|weight|workout|gym|press|work ?bench|grinder|vise/i }],
  ['stool', { types: ['STOOL_SEATING'] }],
  ['stool', { name: /\bstool\b|barstool|bar stool|counter stool/i, not: /toilet|squatty|potty/i }],
  ['armchair', { types: ['CHAIR'], name: /armchair|arm chair|accent chair|club chair|lounge chair|wingback|wing chair|barrel chair|slipper chair|rocking chair|rocker|glider/i, not: /office|gaming|desk chair|task chair|executive|bean ?bag|massage|recliner|swivel|camping|folding|beach|lift chair|camp\b/i }],
  ['chair', { types: ['CHAIR'], not: /office|gaming|desk chair|task chair|executive|bean ?bag|massage|recliner|swivel|camping|beach|lift chair|camp\b|mesh|ergonomic|bean bag|high ?chair|booster/i }],
  ['desk', { types: ['DESK'], not: /phone|holder|tablet|laptop stand|monitor|organi[sz]er|riser|converter|lamp|pad\b|accessor|shelf$|tray/i }],
  ['desk', { name: /\bdesk\b|vanity table|makeup vanity|writing table|secretary/i, not: /organi[sz]er|riser|converter|lamp|pad\b|accessor|chair|tray|stand$|tidy|calendar|clock|fan\b|mat\b/i }],
  ['bookcase', { name: /book ?case|book ?shelf|book shelves|shelving unit|shelf unit|etagere|étagère|ladder shelf|cube (organi[sz]er|storage|shelf)|display shelf|storage shelf|\d[- ]tier shel/i, not: /wall|floating|hanging|closet|shoe|plastic|metal wire|wire shelving|bathroom/i }],
  ['cabinet', { types: ['CABINET'], not: /medicine|mirror|file|filing|bathroom|kitchen sink|metal|steel|locker/i }],
  ['cabinet', { name: /sideboard|buffet|credenza|cupboard|hutch|pantry cabinet|storage cabinet|accent cabinet|bar cabinet|curio|display cabinet|console cabinet/i, not: /medicine|mirror|metal|steel|plastic|bathroom|over the toilet/i }],
  ['table', { types: ['TABLE'], not: /tablecloth|cover|desk|night|bedside|cart|island|tv|media|vanity|folding table.*plastic|ping pong|tennis|pool|card table|massage|picnic table cloth/i }],
  ['table', { name: /dining table|coffee table|side table|end table|console table|accent table|kitchen table|bistro table|cocktail table|nesting tables|sofa table|farmhouse table|pub table|drop[- ]leaf/i, not: /cover|cloth|runner|lamp|bed\b|desk/i }],
];

function kindOf(type: string, name: string, nodes: string[]): FurnitureKind | null {
  if (NOT_PARTS.test(name)) return null;
  for (const [kind, rule] of RULES) {
    const typeOk = rule.types ? rule.types.includes(type) : ANY_HOME.includes(type) || FURNITURE_TYPE.test(type);
    if (!typeOk) continue;
    const nameOk = (!rule.name && !rule.node) || rule.name?.test(name) || (rule.node && nodes.some((n) => rule.node!.test(n)));
    if (!nameOk || rule.not?.test(name)) continue;
    return kind;
  }
  return null;
}
/** Furniture product types that can match name rules too. */
const FURNITURE_TYPE = /TABLE|CHAIR|SOFA|OTTOMAN|STOOL|SHELF|CABINET|DRESSER|DESK|BED|HEADBOARD|BENCH|PLANTER|STORAGE|PICTURE_FRAME|CUTTING_BOARD|RACK|HOOK|CART|BOX|TRUNK|KITCHEN/;

// ---------- reading structure from the listing's words ----------

const NUM: Record<string, number> = { one: 1, single: 1, two: 2, double: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const num = (s: string) => NUM[s.toLowerCase()] ?? Number(s);
const N = '(\\d{1,2}|one|single|two|double|three|four|five|six|seven|eight|nine|ten|twelve)';

/** The largest "N drawers" (or doors, shelves) the text states, if any. */
function counted(text: string, noun: string): number | undefined {
  const re = new RegExp(`\\b${N}[- ]?(?:\\w+[- ]){0,2}?${noun}`, 'gi');
  let best: number | undefined;
  for (const m of text.matchAll(re)) {
    const n = num(m[1]!);
    if (n > 0 && n <= 20) best = Math.max(best ?? 0, n);
  }
  return best;
}

type Labels = Partial<Record<HeadName, string>>;

export function readLabels(kind: FurnitureKind, name: string, text: string, shape: string | undefined): Labels {
  const t = `${name}. ${text}`;
  const has = (re: RegExp) => re.test(t);
  const L: Labels = { kind };

  // What carries it.
  if (has(/wall[- ]mount|floating|mounts? (on|to) (the |a |any )?wall|hang(s|ing)? on (the |a |any )?wall|wall[- ]hung/i)) L.support = 'wall';
  else if (has(/pedestal (base|table)|single pedestal|tulip (base|table)/i)) L.support = 'pedestal';
  else if (has(/trestle/i)) L.support = 'trestle';
  else if (has(/sled (base|legs?|frame)|u[- ]shaped legs|cantilever/i)) L.support = 'sled';
  else if (kind === 'utensil' || kind === 'frame') L.support = kind === 'frame' && has(/wall/i) ? 'wall' : 'none';
  else if (has(/\blegs?\b|\bfeet\b|\bfoot\b(?! ?rest)/i)) L.support = 'legs';
  else if (['bookcase', 'cabinet', 'dresser', 'wardrobe', 'tv-stand', 'chest', 'shoe-rack'].includes(kind) && !has(/caster|wheel/i)) L.support = 'panels';
  if (kind === 'wall-shelf' || kind === 'rack') L.support ??= 'wall';

  // Legs.
  if (has(/splay|angled legs|flared legs|slanted legs|a[- ]frame legs/i)) L.legStyle = 'splayed';
  else if (has(/hairpin/i)) L.legStyle = 'hairpin';
  else if (has(/turned (wood(en)? )?legs|spindle legs|turned spindles|baluster legs|cabriole/i)) L.legStyle = 'turned';
  else if (has(/tapered (wood(en)? |solid wood |\w+ )?legs|tapering legs|pencil legs/i)) L.legStyle = 'tapered';
  else if (has(/(straight|square|block|chunky|post) (wood(en)? )?legs/i)) L.legStyle = 'straight';

  // Top.
  const shapeText = `${shape ?? ''} ${name}`;
  if (/round|circular|oval|circle/i.test(shapeText)) L.top = 'round';
  else if (/rectang|square|oblong/i.test(shapeText)) L.top = 'rect';

  // Counts. No mention at all of drawers or doors means none; shelves only for kinds that seldom have them.
  const drawers = counted(t, 'drawers?');
  if (drawers !== undefined) L.drawers = countAnswer('drawers', drawers);
  else if (has(/\b(a|with|storage|hidden|one) drawer\b|\bdrawer (for|to|with|provides|offers|keeps)/i)) L.drawers = '1';
  else if (!has(/drawer/i)) L.drawers = '0';
  const doors = counted(t, 'doors?');
  if (doors !== undefined && !has(/door ?way|front door|door ?mat/i)) L.doors = countAnswer('doors', doors);
  else if (has(/\b(a|with|one|single) (glass |sliding |barn |cabinet |mesh )?door\b/i)) L.doors = '1';
  else if (!has(/\bdoors?\b|cabinet with|cupboard/i)) L.doors = '0';
  const tiers = counted(t, '(?:tiers?|shelf|shelves|shelving|cubes?|cubbies|compartments?)');
  if (tiers !== undefined) L.shelves = countAnswer('shelves', tiers);
  else if (!has(/shel(f|ves)|tier|cubby|cubbies|compartment/i) && !['bookcase', 'wall-shelf', 'shoe-rack'].includes(kind)) L.shelves = '0';

  // Seating.
  if (has(/armless|without arms|no arms|arm-less/i)) L.arms = 'no';
  else if (has(/armchair|arm chair|\barms\b|armrests?|arm rests?|with arms/i) || kind === 'sofa') L.arms = 'yes';
  else if (kind === 'chair' || kind === 'stool' || kind === 'ottoman') L.arms = 'no';
  if (has(/backless|no back\b|without (a )?back/i) || kind === 'ottoman') L.back = 'no';
  else if (has(/backrest|back rest|\bback support|low[- ]back|high[- ]back|with back|ladder back|slat back|spindle back|curved back|padded back|tufted back/i) || ['chair', 'armchair', 'sofa'].includes(kind)) L.back = 'yes';
  else if (kind === 'stool') L.back = 'no';
  if (has(/upholster|cushion|padded|fabric|velvet|linen|leather|boucle|bouclé|tufted|foam|chenille|polyester/i)) L.upholstered = 'yes';
  else if (has(/solid wood seat|wooden seat|wood seat|saddle seat/i) || ['bench', 'stool', 'chair'].includes(kind)) L.upholstered = 'no';

  // Rails and extras.
  if (has(/footrest|foot rest|stretchers?|crossbar|cross bar|\brungs?\b|cross[- ]brac/i)) L.stretchers = 'yes';
  // Sellers of stools and chairs mention a footrest when there is one; legs mentioned without one suggests none.
  else if (['table', 'desk', 'chair', 'stool', 'bench'].includes(kind) && has(/\blegs\b/i)) L.stretchers = 'no';
  if (has(/(lower|bottom|storage|under|open|second) shelf|shelf (below|underneath|beneath)|2[- ]tier|two[- ]tier|undershelf/i)) L.lowerShelf = 'yes';
  else if (!has(/shel(f|ves)/i)) L.lowerShelf = 'no';
  L.casters = has(/caster|castor|wheels|rolling|locking wheel/i) ? 'yes' : 'no';
  if (has(/(metal|steel|iron|aluminum|aluminium|chrome|brass) (hairpin )?(legs?|frame|base|feet|stand)|hairpin/i)) L.metalBase = 'yes';
  else if (has(/(solid )?(wood|wooden|oak|walnut|pine|acacia|mango|teak|beech|rubberwood|bamboo) (legs?|frame|base|feet)/i)) L.metalBase = 'no';

  for (const h of Object.keys(L) as HeadName[]) if (!asks(h, kind)) delete L[h];
  return L;
}

// ---------- main ----------

async function fetchOnce(path: string, file: string) {
  const dest = join(OUT, file);
  if (existsSync(dest)) return dest;
  const res = await fetch(`${BASE}/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  await writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}
async function* lines(file: string) {
  yield* createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
}
type Tagged = { language_tag?: string; value: string };
const en = (xs?: Tagged[]) => xs?.find((x) => x.language_tag?.startsWith('en'))?.value;
const enAll = (xs?: Tagged[]) => (xs ?? []).filter((x) => x.language_tag?.startsWith('en')).map((x) => x.value);
const hash = (s: string) => createHash('sha1').update(s).digest('hex');
/** Colour and size variants of one product share a name before the first comma. */
const groupOf = (name: string) => name.replace(/^amazon ?brand\s*[-–—:]?\s*/i, '').split(/,| - | – |\(/)[0]!.toLowerCase().replace(/\d+(\.\d+)?\s*("|in|inch|cm)\b/g, '').replace(/\s+/g, ' ').trim();

if (import.meta.main) {
  await mkdir(join(OUT, 'images'), { recursive: true });
  console.log('Fetching ABO metadata (first run only)…');
  const listingsFiles: string[] = [];
  for (const c of '0123456789abcdef') listingsFiles.push(await fetchOnce(`listings/metadata/listings_${c}.json.gz`, `listings_${c}.json.gz`));
  const imagesFile = await fetchOnce('images/metadata/images.csv.gz', 'images.csv.gz');

  type Item = { id: string; kind: FurnitureKind; name: string; group: string; split: 'train' | 'test'; labels: Labels; imageIds: string[]; images?: { id: string; file: string }[] };
  const candidates = new Map<FurnitureKind, Item[]>(KINDS.map((k) => [k, []]));
  const seen = new Set<string>();
  for (const file of listingsFiles) {
    for await (const line of lines(file)) {
      const d = JSON.parse(line);
      const name = en(d.item_name);
      if (!name || !d.main_image_id || seen.has(d.item_id)) continue;
      const type = d.product_type?.[0]?.value ?? '';
      const nodes = (d.node ?? []).map((n: { node_name?: string }) => n.node_name ?? '');
      const kind = kindOf(type, name, nodes);
      if (!kind) continue;
      seen.add(d.item_id);
      const text = [...enAll(d.bullet_point), ...enAll(d.product_description)].join(' ');
      const group = groupOf(name);
      candidates.get(kind)!.push({
        id: d.item_id, kind, name, group,
        // A fifth of the products (all variants of each together) are held out for testing.
        split: parseInt(hash(group).slice(0, 8), 16) % 5 === 0 ? 'test' : 'train',
        labels: readLabels(kind, name, text, en(d.item_shape)),
        imageIds: [d.main_image_id, ...(d.other_image_id ?? [])].slice(0, IMAGES),
      });
    }
  }
  console.log('Candidates:', Object.fromEntries([...candidates].map(([k, v]) => [k, v.length])));
  // At most a few colour variants of each product, then an even spread.
  const picked: Item[] = [];
  for (const [, list] of candidates) {
    const perGroup = new Map<string, number>();
    const sorted = list.sort((a, b) => hash(a.id).localeCompare(hash(b.id))).filter((i) => {
      const n = perGroup.get(i.group) ?? 0;
      perGroup.set(i.group, n + 1);
      return n < 4;
    });
    picked.push(...sorted.slice(0, PER_KIND));
  }
  const wanted = new Set(picked.flatMap((p) => p.imageIds));
  const paths = new Map<string, string>();
  for await (const line of lines(imagesFile)) {
    const [id, , , path] = line.split(',');
    if (wanted.has(id!)) paths.set(id!, path!);
  }
  let downloaded = 0;
  const queue = [...picked];
  async function worker() {
    for (let p = queue.shift(); p; p = queue.shift()) {
      p.images = [];
      for (const id of p.imageIds) {
        const path = paths.get(id);
        if (!path) continue;
        const file = `images/${id}.jpg`;
        if (DOWNLOAD && !existsSync(join(OUT, file))) {
          const res = await fetch(`${BASE}/images/small/${path}`).catch(() => null);
          if (!res?.ok) continue;
          await writeFile(join(OUT, file), Buffer.from(await res.arrayBuffer()));
          downloaded++;
        }
        p.images.push({ id, file });
      }
      delete (p as Partial<Item>).imageIds;
    }
  }
  await Promise.all(Array.from({ length: 16 }, worker));
  const items = picked.filter((p) => p.images!.length);
  await writeFile(
    join(OUT, 'labels.json'),
    JSON.stringify({
      source: 'Amazon Berkeley Objects (ABO)',
      license: 'CC BY 4.0, https://creativecommons.org/licenses/by/4.0/',
      credit: 'Collins et al., "ABO: Dataset and Benchmarks for Real-World 3D Object Understanding", CVPR 2022. Amazon.com, Inc.',
      url: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
      items,
    }),
  );
  const count = (k: FurnitureKind, split: string) => items.filter((i) => i.kind === k && i.split === split).length;
  console.log(`Kept ${items.length} listings, ${items.reduce((n, i) => n + i.images!.length, 0)} photos (${downloaded} new).`);
  console.log(Object.fromEntries(KINDS.map((k) => [k, `${count(k, 'train')}/${count(k, 'test')}`])));
}
