import 'server-only';
import { userToken } from './ebay-auth';

export class EbayError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } }

/** Pull eBay's human-readable message out of an error body. */
export function ebayMessage(body: unknown, status: number): string {
  const errs = (body as { errors?: { longMessage?: string; message?: string }[] })?.errors;
  if (errs?.length) return errs.map((e) => e.longMessage || e.message).filter(Boolean).join(' | ');
  return `eBay request failed (${status}).`;
}

async function call<T = any>(method: string, path: string, body?: unknown, retries = method === 'GET' ? 2 : 0): Promise<T> {
  const token = await userToken();
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://api.ebay.com${path}`, {
      method, cache: 'no-store', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Language': 'en-GB', 'Accept-Language': 'en-GB', 'X-EBAY-C-MARKETPLACE-ID': 'EBAY_GB' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((res.status >= 500 || res.status === 429) && attempt < retries) { await new Promise((r) => setTimeout(r, 1200 * 2 ** attempt)); continue; }
    const text = await res.text();
    const json = text ? (() => { try { return JSON.parse(text); } catch { return { raw: text }; } })() : null;
    if (!res.ok) throw new EbayError(ebayMessage(json, res.status), res.status);
    return json as T;
  }
}

const enc = encodeURIComponent;
export const ebay = {
  optedIn: () => call('GET', '/sell/account/v1/program/get_opted_in_programs'),
  optIn: () => call('POST', '/sell/account/v1/program/opt_in', { programType: 'SELLING_POLICY_MANAGEMENT' }),
  fulfillmentPolicies: () => call('GET', '/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_GB'),
  paymentPolicies: () => call('GET', '/sell/account/v1/payment_policy?marketplace_id=EBAY_GB'),
  returnPolicies: () => call('GET', '/sell/account/v1/return_policy?marketplace_id=EBAY_GB'),
  locations: () => call('GET', '/sell/inventory/v1/location?limit=100'),
  createLocation: (key: string, city: string, region: string, postcode?: string) => call('POST', `/sell/inventory/v1/location/${enc(key)}`, {
    location: { address: postcode ? { postalCode: postcode, city, country: 'GB' } : { city, stateOrProvince: region, country: 'GB' } },
    locationTypes: ['WAREHOUSE'], name: 'GayRetroTCG', merchantLocationStatus: 'ENABLED',
  }),
  putItem: (sku: string, item: unknown) => call('PUT', `/sell/inventory/v1/inventory_item/${enc(sku)}`, item, 3), // PUT is safe to repeat
  offersForSku: (sku: string) => call<{ offers?: { offerId: string; status?: string }[] }>('GET', `/sell/inventory/v1/offer?sku=${enc(sku)}&marketplace_id=EBAY_GB`),
  createOffer: (offer: unknown) => call<{ offerId: string }>('POST', '/sell/inventory/v1/offer', offer),
  updateOffer: (id: string, offer: unknown) => call('PUT', `/sell/inventory/v1/offer/${enc(id)}`, offer, 3),
  publishOffer: (id: string) => call<{ listingId: string }>('POST', `/sell/inventory/v1/offer/${enc(id)}/publish`),
  withdrawOffer: (id: string) => call('POST', `/sell/inventory/v1/offer/${enc(id)}/withdraw`),
  getOffer: (id: string) => call<{ status?: string; listing?: { listingId?: string; listingStatus?: string; soldQuantity?: number } }>('GET', `/sell/inventory/v1/offer/${enc(id)}`),
  ordersSince: (iso: string) => call<{ orders?: EbayOrder[] }>('GET', `/sell/fulfillment/v1/order?filter=${enc(`creationdate:[${iso}..]`)}&limit=200`),
};
export type EbayApi = typeof ebay;
export type EbayOrder = { orderId: string; creationDate: string; cancelStatus?: { cancelState?: string }; lineItems?: { sku?: string; title?: string }[] };
