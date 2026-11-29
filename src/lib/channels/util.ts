// Pure helpers shared by pricing and eBay listing (ported from the local gayretro-pricer tool).

export type ParsedNumber = { num: string | null; raw: string | null; total: string | null; prefix: string | null };

/** "006/165" → num "6"; "SVP 139" → num "139" prefix SVP; "GG14/GG70" → num "GG14". */
export function parseNumber(str: unknown): ParsedNumber {
  if (!str) return { num: null, raw: null, total: null, prefix: null };
  const s = String(str).trim();
  const promo = s.match(/^([A-Za-z]+)\s*-?\s*(\d+)$/);
  if (promo) return { num: String(Number(promo[2])), raw: promo[2], total: null, prefix: promo[1].toUpperCase() };
  const [left, total = null] = s.split('/').map((x) => x.trim());
  const m = left.match(/^([A-Za-z]*)(\d+)([A-Za-z]*)$/);
  if (!m) return { num: left, raw: left, total, prefix: null };
  const [, pre, digits, suf] = m;
  const num = pre || suf ? `${pre}${digits}${suf}` : String(Number(digits));
  return { num, raw: left, total, prefix: pre ? pre.toUpperCase() : null };
}

/** "~£1.50", "£1.50–2", "£6 (1 listing)" → GBP midpoint, or null. */
export function parseComps(str: unknown): number | null {
  if (str == null || str === '') return null;
  if (typeof str === 'number') return Number.isFinite(str) ? str : null;
  const s = String(str).replace(/,/g, '');
  if (/^[\s—–-]*$/.test(s)) return null;
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)/g)]
    .filter((m) => !/listing/i.test(s.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 10)))
    .map((m) => Number(m[1]));
  if (!nums.length) return null;
  return nums.length === 1 ? nums[0] : (nums[0] + nums[1]) / 2;
}

export function percentile(values: number[], p: number): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  if (v.length === 1) return v[0];
  const idx = (v.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return v[lo] + (v[hi] - v[lo]) * (idx - lo);
}
export const median = (values: number[]) => percentile(values, 0.5);

export function roundPrice(x: number, step: number, floor: number): number | null {
  if (!Number.isFinite(x)) return null;
  return Math.max(floor, Math.round(x / step) * step);
}

export function normSet(s: unknown): string {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)/g, '')
    .replace(/scarlet\s*&\s*violet\s*[-—:]?\s*/g, '')
    .replace(/sword\s*&\s*shield\s*[-—:]?\s*/g, '')
    .replace(/\bpokemon\b/g, '')
    .replace(/black star promos?/g, 'promos')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
export function setMatches(a: unknown, b: unknown): boolean {
  const x = normSet(a), y = normSet(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

export type CardLike = { id?: string; name: string; set?: string | null; number?: string | null; language?: string | null; condition?: string | null; holo_type?: string | null; finish?: string | null; rarity?: string | null };

export function variantOf(card: Pick<CardLike, 'holo_type' | 'finish'>): 'reverse' | 'normal' | 'holo' | null {
  const h = `${card.holo_type || ''} ${card.finish || ''}`.toLowerCase();
  if (h.includes('reverse')) return 'reverse';
  if (h.includes('non-holo') || h.includes('non holo')) return 'normal';
  if (h.includes('holo') || h.includes('full art') || h.includes('gold')) return 'holo';
  return null;
}

export type Condition = 'Near Mint' | 'Lightly Played' | 'Moderately Played' | 'Heavily Played' | 'Damaged';
export function normCondition(c: unknown): Condition {
  const s = String(c || '').trim().toLowerCase();
  if (!s || s === 'nm' || s.startsWith('near')) return 'Near Mint';
  if (s === 'lp' || s.startsWith('light')) return 'Lightly Played';
  if (s === 'mp' || s.startsWith('mod')) return 'Moderately Played';
  if (s === 'hp' || s.startsWith('heav')) return 'Heavily Played';
  if (s.startsWith('dam') || s === 'dmg') return 'Damaged';
  return 'Near Mint';
}

/** Drop notes like "(2nd copy)"; unwrap other brackets. */
export function searchName(name: unknown): string {
  return String(name || '')
    .replace(/\(\s*(\d+(st|nd|rd|th)\s+copy|copy\s*\d*|dupe|duplicate|stamped)\s*\)/gi, '')
    .replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
}

const LANG_WORDS: Record<string, RegExp> = {
  japanese: /\b(japanese|jpn|japan|jp)\b/, korean: /\b(korean|kor|kr)\b/, chinese: /\b(chinese|s-chinese|t-chinese)\b/,
  german: /\b(german|deutsch)\b/, french: /\b(french|francais)\b/, italian: /\b(italian|italiano)\b/, spanish: /\b(spanish|espanol)\b/,
};
export function titleLanguage(title: unknown): string | null {
  const t = String(title || '').toLowerCase();
  for (const [lang, re] of Object.entries(LANG_WORDS)) if (re.test(t)) return lang;
  return null;
}
