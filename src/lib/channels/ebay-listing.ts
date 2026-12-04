// Pure builders for eBay listings (tested).
import { normCondition, parseNumber, type CardLike, type Condition } from './util';

export const CATEGORY_ID = '183454'; // CCG Individual Cards

// eBay's ungraded Card Condition values for category 183454 (descriptor 40001).
export const CARD_CONDITION: Record<Condition, { id: string; label: string }> = {
  'Near Mint': { id: '400010', label: 'Near Mint or Better' },
  'Lightly Played': { id: '400015', label: 'Lightly Played (Excellent)' },
  'Moderately Played': { id: '400016', label: 'Moderately Played (Very Good)' },
  'Heavily Played': { id: '400017', label: 'Heavily Played (Poor)' },
  'Damaged': { id: '400017', label: 'Heavily Played (Poor)' },
};

export type ListingCard = CardLike & { id: string; front_image_url?: string | null; back_image_url?: string | null; image_url?: string | null; scan_url?: string | null };

export const skuFor = (card: { id: string }) => `GRT-${card.id}`.slice(0, 50);
const COND_SHORT: Record<Condition, string> = { 'Near Mint': 'NM', 'Lightly Played': 'LP', 'Moderately Played': 'MP', 'Heavily Played': 'HP', 'Damaged': 'DMG' };
const clean = (s: unknown) => String(s || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();

export function buildTitle(card: ListingCard): string {
  const lang = card.language && card.language !== 'English' ? card.language : null;
  const parts = [
    { t: 'Pokémon', keep: 3 },
    { t: card.name, keep: 0 },
    { t: card.number, keep: 0 },
    { t: clean(card.set), keep: 2 },
    { t: lang, keep: 1 },
    { t: /reverse/i.test(card.holo_type || '') ? 'Reverse Holo' : null, keep: 1 },
    { t: card.rarity && !/^(common|uncommon)$/i.test(card.rarity) ? card.rarity.replace(/\s*\(.*?\)/g, '') : null, keep: 4 },
    { t: COND_SHORT[normCondition(card.condition)], keep: 3 },
  ].filter((p): p is { t: string; keep: number } => !!p.t);
  const join = (ps: { t: string }[]) => ps.map((p) => p.t).join(' ').replace(/\s+/g, ' ').trim();
  let ps = parts;
  while (join(ps).length > 80 && ps.some((p) => p.keep > 0)) {
    const worst = Math.max(...ps.map((p) => p.keep));
    let i = -1; ps.forEach((p, j) => { if (p.keep === worst) i = j; });
    ps = ps.filter((_, j) => j !== i);
  }
  return join(ps).slice(0, 80);
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
export function buildDescription(card: ListingCard, footer = "The photos show the actual card you'll receive."): string {
  const cond = CARD_CONDITION[normCondition(card.condition)].label;
  const rows = [['Card', card.name], ['Set', card.set], ['Number', card.number], ['Language', card.language || 'English'], ['Rarity', card.rarity], ['Finish', card.holo_type], ['Condition', `${cond}, ungraded`]].filter(([, v]) => v);
  return `<p><b>${esc(card.name)}</b> – ${esc(card.set)} ${esc(card.number)}</p>\n<ul>${rows.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul>\n<p>${esc(footer)}</p>`;
}

// The catalogue picture (image_url) shows the standard print. For reverse holos it shows the wrong finish, and
// Topps cards have no true catalogue match, so those listings use Gareth's own photos only.
export function ownPhotosOnly(card: ListingCard): boolean {
  return /reverse/i.test(card.holo_type || '') || /topps/i.test([card.set, card.rarity, card.name].filter(Boolean).join(' '));
}
export function imagesFor(card: ListingCard): string[] {
  return [card.front_image_url, card.back_image_url, ownPhotosOnly(card) ? null : card.image_url, card.scan_url]
    .filter((u): u is string => typeof u === 'string' && /^https:\/\//.test(u))
    .filter((u, i, a) => a.indexOf(u) === i).slice(0, 12);
}

export function buildAspects(card: ListingCard): Record<string, string[]> {
  const aspects: Record<string, string[]> = { Game: ['Pokémon TCG'], 'Card Name': [card.name], Language: [card.language || 'English'], Manufacturer: ['The Pokémon Company'] };
  if (card.set) aspects.Set = [clean(card.set)];
  if (card.number) aspects['Card Number'] = [String(card.number)];
  if (card.rarity) aspects.Rarity = [String(card.rarity).replace(/\s*\(.*?\)/g, '').trim()];
  return aspects;
}

export function buildInventoryItem(card: ListingCard) {
  return {
    availability: { shipToLocationAvailability: { quantity: 1 } },
    condition: 'USED_VERY_GOOD', // = 4000 "Ungraded" for trading cards
    conditionDescriptors: [{ name: '40001', values: [CARD_CONDITION[normCondition(card.condition)].id] }],
    product: { title: buildTitle(card), description: buildDescription(card), aspects: buildAspects(card), imageUrls: imagesFor(card) },
  };
}

export type EbayPolicies = { fulfillment: string; payment: string; return: string };
export function buildOffer(card: ListingCard, priceGbp: number, opts: { policies: EbayPolicies; locationKey: string }) {
  return {
    sku: skuFor(card), marketplaceId: 'EBAY_GB', format: 'FIXED_PRICE', availableQuantity: 1, categoryId: CATEGORY_ID,
    listingDescription: buildDescription(card), listingDuration: 'GTC',
    listingPolicies: { fulfillmentPolicyId: opts.policies.fulfillment, paymentPolicyId: opts.policies.payment, returnPolicyId: opts.policies.return },
    merchantLocationKey: opts.locationKey,
    pricingSummary: { price: { value: Number(priceGbp).toFixed(2), currency: 'GBP' } },
  };
}

export function problemsWith(card: ListingCard, priceGbp: number | null | undefined): string[] {
  const p: string[] = [];
  if (!imagesFor(card).length) p.push('no https photo');
  if (!Number(priceGbp)) p.push('no price');
  else if (Number(priceGbp) < 0.99) p.push("price is under eBay's £0.99 minimum");
  if (!card.name) p.push('no name');
  if (!parseNumber(card.number).raw) p.push('no card number');
  return p;
}
