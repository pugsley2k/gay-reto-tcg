import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNumber, parseComps, searchName, normCondition } from './util';
import { blend, cleanListings, ebayQuery, flagFor, PRICING } from './pricing';
import { buildTitle, buildInventoryItem, buildOffer, imagesFor, problemsWith } from './ebay-listing';
import { pushCard, publishCard, syncChannels, withdrawCard, type ChannelCard, type Store, type Api } from './ebay-flow';

const L = (title: string, value: number) => ({ title, price: { value: String(value), currency: 'GBP' } });
const card = (over: Partial<ChannelCard> = {}): ChannelCard => ({
  id: 'abc', name: "Team Rocket's Mewtwo ex", set: 'Glory of Team Rocket', number: '130/098', language: 'Japanese', rarity: 'Ultra Rare (UR) gold',
  holo_type: 'gold full art', condition: 'Near Mint', price: 4000, available: true, sold_at: null,
  front_image_url: 'https://x.supabase.co/front.jpg', back_image_url: 'https://x.supabase.co/back.jpg', image_url: 'http://insecure/img.png', ...over,
});

test('number + comps parsing', () => {
  assert.equal(parseNumber('006/165').num, '6');
  assert.equal(parseNumber('SVP 139').prefix, 'SVP');
  assert.equal(parseNumber('GG14/GG70').num, 'GG14');
  assert.equal(parseComps('£1.50–2'), 1.75);
  assert.equal(parseComps('—'), null);
  assert.equal(searchName('Melmetal ex (2nd copy)'), 'Melmetal ex');
  assert.equal(normCondition('LP'), 'Lightly Played');
});

test('blend keeps the agreeing eBay/Vinted cluster over cheap Cardmarket', () => {
  const r = blend([{ key: 'cardmarket', gbp: 0.66, weight: PRICING.weights.cardmarket }, { key: 'ebay', gbp: 1.77, weight: PRICING.weights.ebay }, { key: 'vinted', gbp: 2, weight: PRICING.weights.vinted }], 'NM');
  assert.deepEqual(r.dropped, ['cardmarket']);
  assert.equal(r.suggested, 1.75);
  assert.equal(blend([], 'NM').confidence, 'none');
  assert.equal(blend([{ key: 'ebay', gbp: 10, weight: 1 }, { key: 'vinted', gbp: 10, weight: 1 }], 'Moderately Played').suggested, 7);
  assert.equal(flagFor(1, 2), 'UNDER');
});

test('eBay listing cleaning: exact single, right language', () => {
  const kept = cleanListings([L('Charizard ex 006/165 151 NM', 6.5), L('PSA 10 Charizard ex 006/165', 40), L('Charizard ex 006/165 Japanese', 5), L('Charizard ex 199/165', 80)],
    { name: 'Charizard ex', number: '006/165', language: 'English', holo_type: 'holo' });
  assert.deepEqual(kept.map((k) => Number(k.price!.value)), [6.5]);
  assert.equal(ebayQuery({ name: 'Comfey', number: 'GG14/GG70' }), 'Comfey GG14');
  assert.equal(ebayQuery({ name: 'Espeon V', number: '035/069', language: 'Korean' }), 'Espeon V 035/069 korean');
});

test('listing payloads', () => {
  const t = buildTitle(card());
  assert.ok(t.length <= 80 && t.includes('130/098') && t.includes('Japanese'), t);
  const item = buildInventoryItem(card({ condition: 'Moderately Played' }));
  assert.equal(item.condition, 'USED_VERY_GOOD');
  assert.deepEqual(item.conditionDescriptors, [{ name: '40001', values: ['400016'] }]);
  assert.deepEqual(imagesFor(card()), ['https://x.supabase.co/front.jpg', 'https://x.supabase.co/back.jpg']);
  const o = buildOffer(card(), 35.25, { policies: { fulfillment: 'F', payment: 'P', return: 'R' }, locationKey: 'gayretro' });
  assert.deepEqual(o.pricingSummary.price, { value: '35.25', currency: 'GBP' });
  assert.ok(problemsWith(card({ front_image_url: null, back_image_url: null }), 5).includes('no https photo'));
});

function fakes(cards: ChannelCard[]) {
  const rows = new Map(cards.map((c) => [c.id, { ...c }]));
  const calls: string[] = [];
  const store: Store = {
    async card(id) { return rows.get(id) ?? null; },
    async update(id, patch) { Object.assign(rows.get(id)!, patch); },
    async markSold(id, channel) { const c = rows.get(id)!; if (c.sold_at) return 'already_sold'; Object.assign(c, { sold_at: 'now', available: false, ...(channel === 'ebay' ? { ebay_status: 'sold' } : {}) }); return 'sold'; },
    async goneButOnEbay() { return [...rows.values()].filter((c) => ['listed', 'offer_created'].includes(c.ebay_status || '') && (!c.available || c.sold_at)); },
  };
  const api: Api = {
    async putItem(sku) { calls.push(`put ${sku}`); return null; },
    async offersForSku() { throw Object.assign(new Error('No offer found'), { status: 404 }); },
    async createOffer() { calls.push('create'); return { offerId: 'O1' }; },
    async updateOffer() { calls.push('update'); return null; },
    async publishOffer(id) { calls.push(`publish ${id}`); return { listingId: 'L1' }; },
    async withdrawOffer(id) { calls.push(`withdraw ${id}`); return null; },
    async ordersSince() { return { orders: [] }; },
  };
  return { rows, calls, store, api };
}
const settings = { fulfillment_policy_id: 'F', payment_policy_id: 'P', return_policy_id: 'R', location_key: 'gayretro' };

test('push → publish → withdraw', async () => {
  const f = fakes([card()]);
  await pushCard({ id: 'abc', priceGbp: 35.25, settings, store: f.store, api: f.api });
  assert.deepEqual(f.calls, ['put GRT-abc', 'create']);
  assert.equal(f.rows.get('abc')!.ebay_status, 'offer_created');
  assert.equal(f.rows.get('abc')!.ebay_price, 3525);
  await publishCard({ id: 'abc', store: f.store, api: f.api });
  assert.equal(f.rows.get('abc')!.ebay_listing_id, 'L1');
  await assert.rejects(pushCard({ id: 'abc', priceGbp: 30, settings, store: f.store, api: f.api }), /Already live/);
  await withdrawCard({ id: 'abc', store: f.store, api: f.api });
  assert.equal(f.rows.get('abc')!.ebay_status, 'withdrawn');
});

test('push refuses without settings or when sold', async () => {
  const f = fakes([card({ available: false, sold_at: 'x' })]);
  await assert.rejects(pushCard({ id: 'abc', priceGbp: 5, settings: { ...settings, location_key: null }, store: f.store, api: f.api }), /item location/);
  await assert.rejects(pushCard({ id: 'abc', priceGbp: 5, settings, store: f.store, api: f.api }), /no longer available/);
  assert.equal(f.calls.length, 0);
});

test('sync: eBay sale marks sold; Vinted/site sale withdraws the eBay listing', async () => {
  const f = fakes([
    card({ id: 'a', ebay_status: 'listed', ebay_offer_id: 'O-a', vinted_item_id: 'V1' }),
    card({ id: 'b', ebay_status: 'listed', ebay_offer_id: 'O-b', available: false, sold_at: '2026-11-28' }),
    card({ id: 'c', ebay_status: 'listed', ebay_offer_id: 'O-c' }),
  ]);
  f.api.ordersSince = async () => ({ orders: [{ orderId: '1', creationDate: '2026-11-29T10:00:00Z', lineItems: [{ sku: 'GRT-a' }, { sku: 'OTHER' }] }] });
  const r = await syncChannels({ store: f.store, api: f.api, since: '2026-11-01' });
  assert.equal(r.soldOnEbay[0].vinted_item_id, 'V1');
  assert.equal(f.rows.get('a')!.ebay_status, 'sold');
  assert.deepEqual(f.calls, ['withdraw O-b']);
  assert.equal(f.rows.get('c')!.ebay_status, 'listed');
});

test('auto-prepare: new cards become unpublished offers; problem cards are recorded, not retried', async () => {
  const { autoPrepare } = await import('./ebay-flow');
  const f = fakes([card({ id: 'ok', price: 500 }), card({ id: 'nophoto', front_image_url: null, back_image_url: null, image_url: null })]);
  f.store.newCardsToPrepare = async () => [...f.rows.values()].filter((c) => !c.ebay_status && !c.ebay_error);
  const r = await autoPrepare({ store: f.store, api: f.api, settings, since: '2026-11-29', priceOf: async () => null });
  assert.deepEqual(r.prepared, ['ok']);
  assert.equal(f.rows.get('ok')!.ebay_status, 'offer_created');
  assert.equal(f.rows.get('ok')!.ebay_price, 500); // fell back to the site price
  assert.match(f.rows.get('nophoto')!.ebay_error!, /no https photo/);
  assert.ok(!f.calls.some((c) => c.startsWith('publish')), 'never publishes');
  const again = await autoPrepare({ store: f.store, api: f.api, settings, since: '2026-11-29', priceOf: async () => 7.25 });
  assert.equal(again.prepared.length + again.skipped.length, 0);
});
