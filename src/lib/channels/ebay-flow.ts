// eBay workflow steps. Each takes its store + api so tests can run against fakes.
import { buildInventoryItem, buildOffer, problemsWith, skuFor, type EbayPolicies, type ListingCard } from './ebay-listing';

export type ChannelCard = ListingCard & {
  price: number | null; available: boolean; sold_at: string | null; vinted_item_id?: string | null;
  ebay_sku?: string | null; ebay_offer_id?: string | null; ebay_listing_id?: string | null; ebay_price?: number | null; ebay_status?: string | null; ebay_error?: string | null;
};
export type EbaySettings = { fulfillment_policy_id: string | null; payment_policy_id: string | null; return_policy_id: string | null; location_key: string | null; last_order_sync?: string | null };

export interface Store {
  card(id: string): Promise<ChannelCard | null>;
  update(id: string, patch: Partial<ChannelCard>): Promise<void>;
  markSold(id: string, channel: 'ebay' | 'vinted', soldAt: string, actor?: string | null): Promise<string>;
  goneButOnEbay(): Promise<ChannelCard[]>; // ebay_status in (listed, offer_created) and (not available or sold)
  newCardsToPrepare?(since: string, limit: number): Promise<ChannelCard[]>; // available, unsold, never on eBay, no ebay_error, created after since
}
export interface Api {
  putItem(sku: string, item: unknown): Promise<unknown>;
  offersForSku(sku: string): Promise<{ offers?: { offerId: string }[] }>;
  createOffer(offer: unknown): Promise<{ offerId: string }>;
  updateOffer(id: string, offer: unknown): Promise<unknown>;
  publishOffer(id: string): Promise<{ listingId: string }>;
  withdrawOffer(id: string): Promise<unknown>;
  ordersSince(iso: string): Promise<{ orders?: { orderId: string; creationDate: string; cancelStatus?: { cancelState?: string }; lineItems?: { sku?: string }[] }[] }>;
}

export function policiesFrom(s: EbaySettings): { policies: EbayPolicies; locationKey: string } {
  const missing = [!s.fulfillment_policy_id && 'postage policy', !s.payment_policy_id && 'payment policy', !s.return_policy_id && 'returns policy', !s.location_key && 'item location'].filter(Boolean);
  if (missing.length) throw new Error(`Choose your ${missing.join(', ')} in Channels → eBay settings first.`);
  return { policies: { fulfillment: s.fulfillment_policy_id!, payment: s.payment_policy_id!, return: s.return_policy_id! }, locationKey: s.location_key! };
}

async function existingOffer(api: Api, sku: string) {
  try { return (await api.offersForSku(sku))?.offers?.[0]?.offerId ?? null; }
  catch (e: any) { if (e?.status === 404 || /No offer found|404/.test(String(e?.message))) return null; throw e; }
}

/** Create/refresh the inventory item and an UNPUBLISHED offer. Safe to repeat. */
export async function pushCard({ id, priceGbp, settings, store, api }: { id: string; priceGbp: number; settings: EbaySettings; store: Store; api: Api }) {
  const cfg = policiesFrom(settings);
  const card = await store.card(id);
  if (!card) throw new Error('Card not found.');
  if (!card.available || card.sold_at) throw new Error('This card is no longer available.');
  if (card.ebay_status === 'listed') throw new Error('Already live on eBay.');
  const problems = problemsWith(card, priceGbp);
  if (problems.length) throw new Error(`Can't list yet: ${problems.join(', ')}.`);
  const sku = skuFor(card);
  await api.putItem(sku, buildInventoryItem(card));
  const offer = buildOffer(card, priceGbp, cfg);
  let offerId = await existingOffer(api, sku);
  if (offerId) await api.updateOffer(offerId, offer);
  else offerId = (await api.createOffer(offer)).offerId;
  await store.update(id, { ebay_sku: sku, ebay_offer_id: offerId, ebay_price: Math.round(priceGbp * 100), ebay_status: 'offer_created', ebay_error: null });
  return { offerId };
}

export async function publishCard({ id, store, api }: { id: string; store: Store; api: Api }) {
  const card = await store.card(id);
  if (!card?.ebay_offer_id || card.ebay_status !== 'offer_created') throw new Error('Push this card to eBay first.');
  if (!card.available || card.sold_at) throw new Error('This card has sold or been hidden, so it was not published.');
  const { listingId } = await api.publishOffer(card.ebay_offer_id);
  await store.update(id, { ebay_listing_id: listingId, ebay_status: 'listed' });
  return { listingId };
}

export async function withdrawCard({ id, store, api }: { id: string; store: Store; api: Api }) {
  const card = await store.card(id);
  if (!card?.ebay_offer_id) throw new Error('This card is not on eBay.');
  if (card.ebay_status === 'listed') await api.withdrawOffer(card.ebay_offer_id);
  await store.update(id, { ebay_status: 'withdrawn' });
}

/** eBay sales → mark sold here; cards sold/hidden elsewhere → withdraw from eBay. */
export async function syncChannels({ store, api, since, log = () => {} }: { store: Store; api: Api; since: string; log?: (s: string) => void }) {
  const soldOnEbay: { id: string; name: string; number?: string | null; vinted_item_id?: string | null; result: string }[] = [];
  const orders = (await api.ordersSince(since))?.orders || [];
  for (const o of orders) {
    const cancel = o.cancelStatus?.cancelState;
    if (cancel && cancel !== 'NONE_REQUESTED') continue;
    for (const li of o.lineItems || []) {
      if (!li.sku?.startsWith('GRT-')) continue;
      const id = li.sku.slice(4);
      const card = await store.card(id);
      if (!card || card.ebay_status === 'sold' || card.sold_at) continue;
      const result = await store.markSold(id, 'ebay', o.creationDate, null);
      soldOnEbay.push({ id, name: card.name, number: card.number, vinted_item_id: card.vinted_item_id, result });
      log(`sold on eBay: ${card.name} ${card.number}`);
    }
  }
  const withdrawn: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const card of await store.goneButOnEbay()) {
    try {
      if (card.ebay_status === 'listed' && card.ebay_offer_id) await api.withdrawOffer(card.ebay_offer_id);
      await store.update(card.id, { ebay_status: 'withdrawn' });
      withdrawn.push(card.id);
    } catch (e: any) { failed.push({ id: card.id, error: String(e?.message || e) }); }
  }
  return { soldOnEbay, withdrawn, failed };
}

/**
 * New stock → unpublished eBay offers, priced by the engine (falls back to the site price).
 * Nothing goes live: the owner publishes from "Waiting to publish". Failures are recorded on the card and not retried automatically.
 */
export async function autoPrepare({ store, api, settings, since, priceOf, limit = 4 }: {
  store: Store; api: Api; settings: EbaySettings; since: string; limit?: number;
  priceOf: (card: ChannelCard) => Promise<number | null>;
}) {
  if (!store.newCardsToPrepare) return { prepared: [] as string[], skipped: [] as { id: string; reason: string }[] };
  policiesFrom(settings); // throws early if settings are incomplete
  const cards = await store.newCardsToPrepare(since, limit);
  const prepared: string[] = [], skipped: { id: string; reason: string }[] = [];
  for (const card of cards) {
    try {
      const suggested = await priceOf(card).catch(() => null);
      const price = suggested ?? (card.price != null ? card.price / 100 : null);
      const problems = problemsWith(card, price);
      if (problems.length) throw new Error(`Can't list yet: ${problems.join(', ')}.`);
      await pushCard({ id: card.id, priceGbp: price!, settings, store, api });
      prepared.push(card.id);
    } catch (e: any) {
      const reason = String(e?.message || e).slice(0, 300);
      skipped.push({ id: card.id, reason });
      await store.update(card.id, { ebay_error: reason }).catch(() => {});
    }
  }
  return { prepared, skipped };
}
