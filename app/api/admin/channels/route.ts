import { NextRequest, NextResponse } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';
import { serverDb } from '@/lib/server-db';
import { connectionStatus, consentUrl, disconnect, newOAuthState, saveApp } from '@/lib/channels/ebay-auth';
import { ebay } from '@/lib/channels/ebay-api';
import { publishCard, pushCard, withdrawCard } from '@/lib/channels/ebay-flow';
import { priceCard } from '@/lib/channels/pricing-sources';
import { flagFor } from '@/lib/channels/pricing';
import { CARD_COLUMNS, getSettings, saveSettings, store } from '@/lib/channels/store';
import { runEbaySync } from '@/lib/channels/sync-runner';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,80}$/.test(v);
const gbp = (v: unknown) => { const n = Number(v); if (!Number.isFinite(n) || n < 0.99 || n > 50000) throw new Error('Enter a price between £0.99 and £50,000.'); return Math.round(n * 100) / 100; };
const short = (s: unknown, max = 120) => (typeof s === 'string' ? s.trim().slice(0, max) : '');

async function admin() { const user = await currentUser(); return user?.publicMetadata?.role === 'admin' ? user : null; }

export async function GET() {
  if (!await admin()) return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
  const db = serverDb();
  const [cards, sales, settings, connection] = await Promise.all([
    db.from('Card').select(CARD_COLUMNS).neq('id', 'demo-gardevoir-ex').is('sold_at', null).order('createdAt', { ascending: false }).limit(1000),
    db.from('Card').select(`${CARD_COLUMNS},card_sales(order_id)`).not('sold_at', 'is', null).order('sold_at', { ascending: false }).limit(150),
    getSettings().catch((e) => ({ error: e.message })),
    connectionStatus(),
  ]);
  if (cards.error || sales.error) return NextResponse.json({ error: 'Could not load stock. The Channels database migration may not be installed yet.' }, { status: 503 });
  return NextResponse.json({ cards: cards.data, sales: sales.data, settings, connection }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const user = await admin();
  if (!user) return NextResponse.json({ error: 'Admin access required.' }, { status: 403 });
  if (req.headers.get('origin') !== req.nextUrl.origin) return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  try {
    const body = await req.json();
    switch (body.action) {
      case 'save-app': {
        await saveApp({ appId: short(body.appId), certId: short(body.certId), ruName: short(body.ruName) });
        return NextResponse.json({ message: 'eBay app keys saved. Now click Connect eBay.' });
      }
      case 'connect': {
        const state = newOAuthState();
        const res = NextResponse.json({ url: await consentUrl(state) });
        res.cookies.set('ebay_oauth_state', state, { httpOnly: true, secure: true, sameSite: 'lax', path: '/api/admin/channels', maxAge: 600 });
        return res;
      }
      case 'disconnect': { await disconnect(); return NextResponse.json({ message: 'eBay disconnected. Your listings on eBay are unchanged.' }); }
      case 'options': {
        const [f, p, r, l] = await Promise.all([ebay.fulfillmentPolicies(), ebay.paymentPolicies(), ebay.returnPolicies(), ebay.locations()]);
        return NextResponse.json({
          fulfillment: (f.fulfillmentPolicies || []).map((x: any) => ({ id: x.fulfillmentPolicyId, name: x.name, detail: x.shippingOptions?.[0]?.shippingServices?.[0] ? `${x.shippingOptions[0].shippingServices[0].shippingServiceCode} · £${x.shippingOptions[0].shippingServices[0].shippingCost?.value ?? '?'}` : '' })),
          payment: (p.paymentPolicies || []).map((x: any) => ({ id: x.paymentPolicyId, name: x.name })),
          returns: (r.returnPolicies || []).map((x: any) => ({ id: x.returnPolicyId, name: x.name, detail: x.returnsAccepted ? `${x.returnPeriod?.value ?? ''} ${x.returnPeriod?.unit?.toLowerCase() ?? ''}` : 'No returns' })),
          locations: (l.locations || []).map((x: any) => ({ id: x.merchantLocationKey, name: [x.location?.address?.city, x.location?.address?.postalCode].filter(Boolean).join(' ') || x.merchantLocationKey })),
        });
      }
      case 'save-settings': {
        const patch: Record<string, unknown> = {};
        for (const k of ['fulfillment_policy_id', 'payment_policy_id', 'return_policy_id', 'location_key']) if (k in body) patch[k] = short(body[k], 60) || null;
        for (const k of ['postage_label', 'returns_label']) if (k in body) patch[k] = short(body[k], 160) || null;
        if (typeof body.sync_enabled === 'boolean') patch.sync_enabled = body.sync_enabled;
        if (typeof body.auto_prepare === 'boolean') { patch.auto_prepare = body.auto_prepare; if (body.auto_prepare) patch.auto_prepare_since = new Date().toISOString(); }
        await saveSettings(patch);
        return NextResponse.json({ message: 'eBay settings saved.' });
      }
      case 'create-location': {
        const city = short(body.city, 60); if (!city) throw new Error('Enter a town.');
        await ebay.createLocation('gayretro', city, short(body.region, 60) || 'Wales', short(body.postcode, 10) || undefined);
        await saveSettings({ location_key: 'gayretro' });
        return NextResponse.json({ message: `Item location set to ${city}.` });
      }
      case 'price': {
        const ids: string[] = (Array.isArray(body.ids) ? body.ids : []).filter(isId).slice(0, 5);
        const { data, error } = await serverDb().from('Card').select('id,name,set,number,language,condition,holo_type,finish,rarity,price').in('id', ids);
        if (error) throw new Error('Could not read those cards.');
        const results = await Promise.all((data || []).map(async (c: any) => {
          const r = await priceCard(c).catch(() => null);
          return { id: c.id, result: r, flag: r ? flagFor(c.price != null ? c.price / 100 : null, r.suggested) : '' };
        }));
        return NextResponse.json({ results });
      }
      case 'set-price': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        const pence = Math.round(gbp(body.price) * 100);
        const { error } = await serverDb().rpc('edit_inventory_card', { p_id: body.id, p_updates: { price: pence }, p_delete: false });
        if (error) throw new Error(/reserved/i.test(error.message) ? error.message : 'Could not update the price.');
        return NextResponse.json({ message: `Site price set to £${(pence / 100).toFixed(2)}. Remember to match it on Vinted.` });
      }
      case 'push': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        const r = await pushCard({ id: body.id, priceGbp: gbp(body.price), settings: await getSettings(), store, api: ebay });
        return NextResponse.json({ message: 'Ready on eBay (not live yet).', ...r });
      }
      case 'publish': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        const r = await publishCard({ id: body.id, store, api: ebay });
        return NextResponse.json({ message: 'Live on eBay.', url: `https://www.ebay.co.uk/itm/${r.listingId}`, ...r });
      }
      case 'withdraw': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        await withdrawCard({ id: body.id, store, api: ebay });
        return NextResponse.json({ message: 'Removed from eBay.' });
      }
      case 'sold-vinted': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        const result = await store.markSold(body.id, 'vinted', new Date().toISOString(), user.id);
        await serverDb().from('Card').update({ vinted_removed_at: new Date().toISOString() }).eq('id', body.id);
        const sync = await runEbaySync('manual', { prepare: false }).catch(() => null);
        return NextResponse.json({ message: result === 'already_sold' ? 'That card was already marked sold.' : result === 'reserved_conflict' ? 'Marked sold — but it was in a website checkout at the same moment. Check Orders.' : `Marked sold on Vinted${sync && 'withdrawn' in sync && sync.withdrawn ? ' and removed from eBay' : ''}.` });
      }
      case 'vinted-removed': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        const { error } = await serverDb().from('Card').update({ vinted_removed_at: new Date().toISOString() }).eq('id', body.id);
        if (error) throw new Error('Could not save that.');
        return NextResponse.json({ message: 'Ticked off.' });
      }
      case 'clear-ebay-error': {
        if (!isId(body.id)) throw new Error('Invalid card.');
        const { error } = await serverDb().from('Card').update({ ebay_error: null }).eq('id', body.id);
        if (error) throw new Error('Could not reset that card.');
        return NextResponse.json({ message: 'It will be tried again on the next sync.' });
      }
      case 'sync': return NextResponse.json({ message: 'Sync finished.', result: await runEbaySync('manual') });
      default: throw new Error('Unknown action.');
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Request failed.' }, { status: 400 });
  }
}
