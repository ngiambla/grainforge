// What the parts model is asked about a photo: the kind of furniture, and how
// it is built (what it stands on, its legs, drawers, doors, shelves, arms...).
// Pure data with no imports, shared by the app, the tests and the training
// scripts in scripts/parts/ (which run it directly with Node).

/** Every kind GrainForge recognises and can build. */
export const KINDS = [
  'table', 'desk', 'bench', 'stool', 'chair', 'armchair', 'sofa', 'ottoman',
  'bookcase', 'wall-shelf', 'shoe-rack', 'cabinet', 'dresser', 'nightstand', 'tv-stand', 'wardrobe', 'cart', 'chest',
  'bed', 'headboard', 'frame', 'rack', 'planter', 'utensil',
] as const;
export type FurnitureKind = (typeof KINDS)[number];

/** How the general builder (compose.ts) treats a kind. */
export type Family = 'legs' | 'seat' | 'case' | 'wall' | 'bed' | 'flat';

export interface KindInfo {
  label: string;
  family: Family;
  /** Everyday names, for zero-shot recognition with SigLIP or CLIP. */
  prompts: string[];
}

export const KIND_INFO: Record<FurnitureKind, KindInfo> = {
  table: { label: 'Table', family: 'legs', prompts: ['a wooden table', 'a dining table', 'a coffee table', 'a side table', 'a console table'] },
  desk: { label: 'Desk', family: 'legs', prompts: ['a desk', 'a writing desk', 'a computer desk', 'a vanity table'] },
  bench: { label: 'Bench', family: 'seat', prompts: ['a wooden bench', 'a garden bench', 'an entryway bench', 'a storage bench'] },
  stool: { label: 'Stool', family: 'seat', prompts: ['a wooden stool', 'a bar stool', 'a step stool', 'a counter stool'] },
  chair: { label: 'Chair', family: 'seat', prompts: ['a wooden chair', 'a dining chair', 'a side chair', 'a kitchen chair'] },
  armchair: { label: 'Armchair', family: 'seat', prompts: ['an armchair', 'an accent chair', 'a lounge chair', 'a club chair'] },
  sofa: { label: 'Sofa', family: 'seat', prompts: ['a sofa', 'a couch', 'a loveseat', 'a settee'] },
  ottoman: { label: 'Ottoman or footstool', family: 'seat', prompts: ['an ottoman', 'a footstool', 'a pouf'] },
  bookcase: { label: 'Bookcase', family: 'case', prompts: ['a bookcase', 'a bookshelf', 'an open shelving unit', 'a ladder shelf'] },
  'wall-shelf': { label: 'Wall shelf', family: 'wall', prompts: ['a floating wall shelf', 'a wall-mounted shelf', 'a wall shelf'] },
  'shoe-rack': { label: 'Shoe rack', family: 'case', prompts: ['a shoe rack', 'a shoe storage bench', 'a shoe cabinet'] },
  cabinet: { label: 'Cabinet', family: 'case', prompts: ['a wooden cabinet', 'a sideboard', 'a buffet cabinet', 'a storage cupboard'] },
  dresser: { label: 'Dresser', family: 'case', prompts: ['a dresser', 'a chest of drawers', 'a drawer unit'] },
  nightstand: { label: 'Nightstand', family: 'case', prompts: ['a nightstand', 'a bedside table', 'a night stand with a drawer'] },
  'tv-stand': { label: 'TV stand', family: 'case', prompts: ['a TV stand', 'a media console', 'an entertainment center'] },
  wardrobe: { label: 'Wardrobe', family: 'case', prompts: ['a wardrobe', 'an armoire', 'a clothes closet cabinet'] },
  cart: { label: 'Cart or kitchen island', family: 'case', prompts: ['a bar cart', 'a kitchen island', 'a rolling cart'] },
  chest: { label: 'Chest or box', family: 'case', prompts: ['a storage chest', 'a blanket chest', 'a wooden trunk', 'a wooden storage box'] },
  bed: { label: 'Bed frame', family: 'bed', prompts: ['a bed frame', 'a wooden bed', 'a platform bed', 'a bed with a headboard'] },
  headboard: { label: 'Headboard', family: 'bed', prompts: ['a headboard', 'an upholstered headboard', 'a wooden headboard'] },
  frame: { label: 'Picture frame', family: 'flat', prompts: ['a picture frame', 'a wooden picture frame', 'a mirror frame'] },
  rack: { label: 'Wall peg rack', family: 'wall', prompts: ['a wall-mounted peg rack', 'a coat rack with pegs', 'a wall rack with hooks'] },
  planter: { label: 'Planter or plant stand', family: 'case', prompts: ['a wooden planter box', 'a raised garden bed', 'a plant stand'] },
  utensil: { label: 'Wooden utensil', family: 'flat', prompts: ['a wooden spoon', 'a wooden spatula', 'a wooden kitchen utensil', 'a wooden cutting board'] },
};

/**
 * The structure questions, each with its answers. Counts top out at a "+"
 * bucket. Some questions only make sense for some kinds (arms on seating);
 * see `asks`.
 */
export const HEADS = {
  kind: KINDS,
  /** What carries the piece. */
  support: ['legs', 'panels', 'pedestal', 'trestle', 'sled', 'wall', 'none'],
  legStyle: ['straight', 'tapered', 'turned', 'splayed', 'hairpin'],
  top: ['rect', 'round'],
  drawers: ['0', '1', '2', '3', '4', '5', '6+'],
  doors: ['0', '1', '2', '3', '4+'],
  shelves: ['0', '1', '2', '3', '4', '5', '6+'],
  arms: ['no', 'yes'],
  back: ['no', 'yes'],
  stretchers: ['no', 'yes'],
  lowerShelf: ['no', 'yes'],
  casters: ['no', 'yes'],
  upholstered: ['no', 'yes'],
  metalBase: ['no', 'yes'],
} as const;
export type HeadName = keyof typeof HEADS;
export const HEAD_NAMES = Object.keys(HEADS) as HeadName[];
export type HeadAnswer<H extends HeadName> = (typeof HEADS)[H][number];

/** Probability of each answer, per question. */
export type PartsPrediction = { [H in HeadName]: Record<string, number> };

/**
 * Zero-shot prompts for each answer (the baseline the trained model is
 * measured against). Kind prompts come from KIND_INFO.
 */
export const ANSWER_PROMPTS: { [H in Exclude<HeadName, 'kind'>]: Record<(typeof HEADS)[H][number], string> } = {
  support: {
    legs: 'furniture standing on legs',
    panels: 'furniture standing on solid side panels',
    pedestal: 'furniture on a single central pedestal base',
    trestle: 'a table on a trestle base',
    sled: 'furniture on a sled base',
    wall: 'furniture mounted on a wall',
    none: 'a small handheld wooden object',
  },
  legStyle: {
    straight: 'furniture with straight square legs',
    tapered: 'furniture with tapered legs',
    turned: 'furniture with turned spindle legs',
    splayed: 'furniture with splayed angled legs',
    hairpin: 'furniture with metal hairpin legs',
  },
  top: { rect: 'furniture with a rectangular top', round: 'furniture with a round top' },
  drawers: { '0': 'furniture with no drawers', '1': 'furniture with one drawer', '2': 'furniture with two drawers', '3': 'furniture with three drawers', '4': 'furniture with four drawers', '5': 'furniture with five drawers', '6+': 'furniture with six or more drawers' },
  doors: { '0': 'furniture with no doors', '1': 'a cabinet with one door', '2': 'a cabinet with two doors', '3': 'a cabinet with three doors', '4+': 'a cabinet with four doors' },
  shelves: { '0': 'furniture with no shelves', '1': 'furniture with one shelf', '2': 'furniture with two shelves', '3': 'furniture with three shelves', '4': 'furniture with four shelves', '5': 'furniture with five shelves', '6+': 'furniture with six shelves' },
  arms: { no: 'a seat without armrests', yes: 'a seat with armrests' },
  back: { no: 'a backless seat', yes: 'a seat with a backrest' },
  stretchers: { no: 'furniture with no rails between the legs', yes: 'furniture with stretchers or a footrest between the legs' },
  lowerShelf: { no: 'a table with nothing under the top', yes: 'a table with a lower shelf' },
  casters: { no: 'furniture without wheels', yes: 'furniture on caster wheels' },
  upholstered: { no: 'bare wooden furniture', yes: 'upholstered furniture with fabric cushions' },
  metalBase: { no: 'furniture with a wooden base', yes: 'furniture with a metal frame or metal legs' },
};

const SEATING: readonly FurnitureKind[] = ['bench', 'stool', 'chair', 'armchair', 'sofa', 'ottoman'];
const LEGGY: readonly FurnitureKind[] = ['table', 'desk', 'bench', 'stool', 'chair', 'armchair', 'sofa', 'ottoman', 'nightstand', 'cabinet', 'dresser', 'tv-stand', 'bed', 'planter', 'shoe-rack', 'bookcase', 'cart'];

/** Whether a question applies to a kind (others are ignored in training and use). */
export function asks(head: HeadName, kind: FurnitureKind): boolean {
  switch (head) {
    case 'arms':
    case 'back':
    case 'upholstered': return SEATING.includes(kind) || kind === 'headboard';
    case 'legStyle':
    case 'stretchers': return LEGGY.includes(kind);
    case 'top': return ['table', 'desk', 'stool', 'ottoman', 'planter', 'nightstand', 'frame'].includes(kind);
    case 'lowerShelf': return ['table', 'desk', 'bench', 'cart', 'stool'].includes(kind);
    default: return true;
  }
}

/** The bucket a count falls in, e.g. 7 -> '6+'. */
export function countAnswer(head: 'drawers' | 'doors' | 'shelves', n: number): string {
  const answers = HEADS[head] as readonly string[];
  const last = answers[answers.length - 1]!;
  const max = parseInt(last, 10);
  return n >= max ? last : String(n);
}

/** A count back from its bucket ('6+' -> 6). */
export const answerCount = (a: string) => parseInt(a, 10) || 0;

/** How a name becomes a zero-shot prompt. */
export const zeroShotPrompt = (name: string) => `a photo of ${name}`;

/** Every zero-shot prompt, kinds first. */
export function allPrompts(): string[] {
  const out = KINDS.flatMap((k) => KIND_INFO[k].prompts.map(zeroShotPrompt));
  for (const answers of Object.values(ANSWER_PROMPTS)) out.push(...Object.values(answers).map(zeroShotPrompt));
  return [...new Set(out)];
}
