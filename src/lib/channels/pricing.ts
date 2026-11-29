// Pricing engine — pure parts (tested). Network sources live in pricing-sources.ts.
import { median, normCondition, parseNumber, roundPrice, searchName, titleLanguage, type CardLike, type Condition } from './util';

export const PRICING = {
  // Tuned on the 29 Nov 2026 backtest of 70 sold cards: sale prices were ~0.9× eBay UK and ~1.0× Vinted
  // comps, but ~2.2× Cardmarket/TCGplayer — EU/US prices run far below UK resale for cheap singles.
  weights: { ebay: 0.55, vinted: 0.35, cardmarket: 0.1, tcgplayer: 0 },
  ebayPercentile: 0.3, // eBay only shows asking prices; P30 stands in for sold prices
  ebayMinSamples: 3,
  condition: { 'Near Mint': 1, 'Lightly Played': 0.85, 'Moderately Played': 0.7, 'Heavily Played': 0.5, 'Damaged': 0.35 } as Record<Condition, number>,
  markup: 0,
  roundTo: 0.25,
  floor: 1,
  outlierRatio: 2,
  flagUnder: 0.15,
  flagOver: 0.2,
  fxFallback: { EUR: 0.85, USD: 0.79 },
};
export type PricingConfig = typeof PRICING;

export type SourcePrice = { key: 'ebay' | 'vinted' | 'cardmarket' | 'tcgplayer'; gbp: number | null; weight: number };
export type Blend = { market: number | null; suggested: number | null; confidence: 'high' | 'medium' | 'low' | 'none'; spread: number | null; condition: Condition; used: string[]; dropped: string[] };

export function blend(sources: SourcePrice[], condition: unknown, cfg: PricingConfig = PRICING): Blend {
  let usable = sources.filter((s) => s.gbp != null && Number.isFinite(s.gbp) && s.gbp > 0 && s.weight > 0) as (SourcePrice & { gbp: number })[];
  const dropped: string[] = [];
  let disagree = false;
  if (usable.length >= 3) {
    // Keep the biggest group (by weight) whose prices sit within outlierRatio of each other.
    const sorted = [...usable].sort((a, b) => a.gbp - b.gbp);
    let best = [sorted[0]], bestW = -1;
    for (let i = 0; i < sorted.length; i++) {
      const group = sorted.filter((s, j) => j >= i && s.gbp <= sorted[i].gbp * cfg.outlierRatio);
      const w = group.reduce((a, s) => a + s.weight, 0) + group.length * 1e-6;
      if (w > bestW) { best = group; bestW = w; }
    }
    for (const s of usable) if (!best.includes(s)) dropped.push(s.key);
    usable = best;
  } else if (usable.length === 2) {
    const [a, b] = usable;
    if (Math.max(a.gbp, b.gbp) / Math.min(a.gbp, b.gbp) > cfg.outlierRatio * 1.5) {
      const keep = a.weight >= b.weight ? a : b;
      dropped.push(keep === a ? b.key : a.key);
      usable = [keep];
      disagree = true;
    }
  }
  const cond = normCondition(condition);
  if (!usable.length) return { market: null, suggested: null, confidence: 'none', spread: null, condition: cond, used: [], dropped };
  const wSum = usable.reduce((a, s) => a + s.weight, 0);
  const market = usable.reduce((a, s) => a + s.gbp * (s.weight / wSum), 0);
  const vals = usable.map((s) => s.gbp);
  const spread = Math.max(...vals) / Math.min(...vals);
  const confidence: Blend['confidence'] = disagree || usable.length === 1 ? 'low' : spread <= 1.35 ? 'high' : spread <= 1.8 ? 'medium' : 'low';
  const suggested = roundPrice(market * (cfg.condition[cond] ?? 1) * (1 + cfg.markup), cfg.roundTo, cfg.floor);
  return { market: Math.round(market * 100) / 100, suggested, confidence, spread: Math.round(spread * 100) / 100, condition: cond, used: usable.map((s) => s.key), dropped };
}

export function flagFor(current: number | null | undefined, suggested: number | null, cfg: PricingConfig = PRICING): 'UNDER' | 'OVER' | 'OK' | '' {
  if (current == null || suggested == null) return '';
  if (current < suggested * (1 - cfg.flagUnder)) return 'UNDER';
  if (current > suggested * (1 + cfg.flagOver)) return 'OVER';
  return 'OK';
}

const JUNK = /\b(psa|cgc|bgs|beckett|sgc|ace\s?grading|tag\s?\d|graded|slab|lot|bundle|job\s?lot|collection|x\s?\d+|\d+\s?x\b|proxy|orica|custom|fan\s?art|metal|gold\s?plated|sticker|sleeves?|binder|booster|sealed|etb|tin|code\s?card|digital|pick|choose|select|you\s?choose|multi|playmat|jumbo|oversized?)\b/i;
export type EbayListing = { title?: string; price?: { value: string; currency?: string } };

/** Keep only eBay listings that look like this exact single card. */
export function cleanListings(items: EbayListing[], card: CardLike): EbayListing[] {
  const { raw, num, total, prefix } = parseNumber(card.number);
  const lang = String(card.language || 'English').toLowerCase();
  const isReverse = /reverse/i.test(card.holo_type || '');
  const nameWords = searchName(card.name).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && w !== 'the');
  const pats: string[] = [];
  if (raw && total) pats.push(`${raw}/${total}`, `${num}/${total}`, `${num}/${Number(total)}`);
  if (prefix && !total) pats.push(`${prefix}${raw}`, `${prefix} ${raw}`, `${prefix}${num}`, `${prefix} ${num}`);
  if (raw && /[a-z]/i.test(raw)) pats.push(raw);
  if (!pats.length && raw) pats.push(raw);
  return items.filter((it) => {
    const t = String(it.title || '').toLowerCase();
    if (JUNK.test(t)) return false;
    if (it.price?.currency && it.price.currency !== 'GBP') return false;
    if (!nameWords.every((w) => t.includes(w))) return false;
    const tn = t.replace(/\s+/g, ' ');
    if (pats.length && !pats.some((p) => tn.includes(p.toLowerCase()))) return false;
    const tl = titleLanguage(t);
    if (lang === 'english' ? tl !== null : tl !== lang) return false;
    if (isReverse !== /reverse/.test(t)) return false;
    return true;
  });
}

export function ebayQuery(card: CardLike): string {
  const { raw, total, prefix } = parseNumber(card.number);
  const numText = total ? (/[a-z]/i.test(raw || '') ? raw : `${raw}/${total}`) : prefix ? `${prefix}${raw}` : raw || '';
  const l = String(card.language || 'English').toLowerCase();
  return `${searchName(card.name)} ${numText}${l === 'english' ? '' : ` ${l}`}`.trim();
}

export { median };
