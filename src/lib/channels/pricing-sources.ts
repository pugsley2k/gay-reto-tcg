import 'server-only';
import { appToken } from './ebay-auth';
import { blend, cleanListings, ebayQuery, PRICING, type Blend } from './pricing';
import { parseComps, parseNumber, percentile, searchName, setMatches, variantOf, type CardLike } from './util';

const json = async (url: string, init: RequestInit = {}, retries = 2): Promise<any> => {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if ((res.status >= 500 || res.status === 429) && attempt < retries) { await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
};

let fx: { EUR: number; USD: number; source: string; at: number } | null = null;
export async function rates() {
  if (fx && Date.now() - fx.at < 6 * 3600e3) return fx;
  try { const j = await json('https://api.frankfurter.app/latest?from=GBP&to=EUR,USD', {}, 1); fx = { EUR: 1 / j.rates.EUR, USD: 1 / j.rates.USD, source: `ECB ${j.date}`, at: Date.now() }; }
  catch { fx = { ...PRICING.fxFallback, source: 'fallback', at: Date.now() }; }
  return fx;
}

// Cardmarket (EUR) + TCGplayer (USD) via the Pokémon TCG API — English cards only.
const ptcgCache = new Map<string, any>();
async function pokemonTcg(card: CardLike): Promise<{ cardmarketEur: number | null; tcgplayerUsd: number | null; note: string }> {
  if (String(card.language || 'English').toLowerCase() !== 'english') return { cardmarketEur: null, tcgplayerUsd: null, note: 'not covered (non-English)' };
  const key = `${card.name}|${card.set}|${card.number}`;
  let rec = ptcgCache.get(key);
  if (rec === undefined) {
    const { num, raw, prefix, total } = parseNumber(card.number);
    const name = `"${searchName(card.name).replace(/"/g, '')}"`;
    const tries = [num && `name:${name} number:${num}`, prefix && raw && !total && `name:${name} number:${prefix}${raw}`, `name:${name}`].filter(Boolean) as string[];
    rec = null;
    for (const q of tries) {
      const res = await json(`https://api.pokemontcg.io/v2/cards?q=${encodeURIComponent(q)}&pageSize=50&select=id,name,number,set,cardmarket,tcgplayer`,
        { headers: process.env.POKEMON_API_KEY ? { 'X-Api-Key': process.env.POKEMON_API_KEY } : {} }).catch(() => null);
      const hits: any[] = res?.data || [];
      if (!hits.length) continue;
      const scored = hits.map((h) => {
        let s = 0;
        if (setMatches(h.set?.name, card.set) || setMatches(`${h.set?.series} ${h.set?.name}`, card.set)) s += 2;
        const hn = parseNumber(h.number).num;
        if (num && hn && (hn === num || h.number === `${prefix}${raw}`)) s += 2;
        if (total && String(h.set?.printedTotal) === String(Number(total))) s += 1;
        return { h, s };
      }).sort((a, b) => b.s - a.s);
      if (scored[0].s >= 3 || (hits.length === 1 && scored[0].s >= 2)) { rec = scored[0].h; break; }
    }
    ptcgCache.set(key, rec);
  }
  if (!rec) return { cardmarketEur: null, tcgplayerUsd: null, note: 'no confident Cardmarket match' };
  const variant = variantOf(card);
  const cm = rec.cardmarket?.prices;
  const cmPick = cm ? (variant === 'reverse' ? cm.reverseHoloTrend || cm.reverseHoloAvg7 : cm.trendPrice || cm.avg7 || cm.avg30) : null;
  const tp = rec.tcgplayer?.prices || {};
  const order = variant === 'reverse' ? ['reverseHolofoil'] : variant === 'normal' ? ['normal', 'unlimited'] : ['holofoil', 'unlimitedHolofoil', '1stEditionHolofoil', 'normal'];
  const tpPick = order.map((k) => tp[k]?.market ?? tp[k]?.mid).find((v) => v > 0) ?? null;
  return { cardmarketEur: cmPick > 0 ? cmPick : null, tcgplayerUsd: tpPick, note: `matched ${rec.set?.name} #${rec.number}` };
}

async function ebayUk(card: CardLike): Promise<{ gbp: number | null; n: number; note: string }> {
  const token = await appToken().catch(() => null);
  if (!token) return { gbp: null, n: 0, note: 'eBay keys not saved' };
  const q = ebayQuery(card);
  const params = new URLSearchParams({ q, category_ids: '183454', filter: 'buyingOptions:{FIXED_PRICE},itemLocationCountry:GB,priceCurrency:GBP', limit: '100' });
  const res = await json(`https://api.ebay.com/buy/browse/v1/item_summary/search?${params}`, { headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_GB' } }).catch(() => null);
  if (!res) return { gbp: null, n: 0, note: 'eBay search failed' };
  const kept = cleanListings(res.itemSummaries || [], card);
  const prices = kept.map((i) => Number(i.price?.value)).filter((x) => x > 0);
  return { gbp: percentile(prices, PRICING.ebayPercentile), n: prices.length, note: `eBay "${q}": ${prices.length} matching listings` };
}

export type PriceResult = Blend & { sources: Record<'ebay' | 'vinted' | 'cardmarket' | 'tcgplayer', number | null>; ebayCount: number; notes: string[] };
export async function priceCard(card: CardLike & { vinted_comps?: string | number | null }): Promise<PriceResult> {
  const [r, p, e] = await Promise.all([rates(), pokemonTcg(card).catch(() => ({ cardmarketEur: null, tcgplayerUsd: null, note: 'Cardmarket lookup failed' })), ebayUk(card)]);
  const sources = {
    ebay: e.gbp,
    vinted: parseComps(card.vinted_comps ?? null),
    cardmarket: p.cardmarketEur != null ? p.cardmarketEur * r.EUR : null,
    tcgplayer: p.tcgplayerUsd != null ? p.tcgplayerUsd * r.USD : null,
  };
  const w = PRICING.weights;
  const result = blend([
    { key: 'ebay', gbp: sources.ebay, weight: e.n >= PRICING.ebayMinSamples ? w.ebay : w.ebay / 2 },
    { key: 'vinted', gbp: sources.vinted, weight: w.vinted },
    { key: 'cardmarket', gbp: sources.cardmarket, weight: w.cardmarket },
    { key: 'tcgplayer', gbp: sources.tcgplayer, weight: w.tcgplayer },
  ], card.condition);
  const round = (x: number | null) => (x == null ? null : Math.round(x * 100) / 100);
  return { ...result, sources: { ebay: round(sources.ebay), vinted: round(sources.vinted), cardmarket: round(sources.cardmarket), tcgplayer: round(sources.tcgplayer) }, ebayCount: e.n, notes: [e.note, p.note] };
}
