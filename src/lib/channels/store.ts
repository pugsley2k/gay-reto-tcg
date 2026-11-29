import 'server-only';
import { serverDb } from '../server-db';
import type { ChannelCard, EbaySettings, Store } from './ebay-flow';

export const CARD_COLUMNS = 'id,name,set,number,language,condition,holo_type,finish,rarity,price,available,sold_at,sold_channel,image_url,front_image_url,back_image_url,scan_url,vinted_item_id,vinted_removed_at,ebay_sku,ebay_offer_id,ebay_listing_id,ebay_price,ebay_status,ebay_error,ebay_updated_at,createdAt';

export const store: Store = {
  async card(id) {
    const { data, error } = await serverDb().from('Card').select(CARD_COLUMNS).eq('id', id).maybeSingle();
    if (error) throw new Error('Could not read the card.');
    return data as ChannelCard | null;
  },
  async update(id, patch) {
    const { error } = await serverDb().from('Card').update({ ...patch, ebay_updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error('Could not save the eBay details on this card.');
  },
  async markSold(id, channel, soldAt, actor) {
    const { data, error } = await serverDb().rpc('mark_card_sold_elsewhere', { p_id: id, p_channel: channel, p_sold_at: soldAt, p_actor: actor ?? null });
    if (error) throw new Error('Could not mark the card as sold.');
    return data as string;
  },
  async goneButOnEbay() {
    const { data, error } = await serverDb().from('Card').select(CARD_COLUMNS).in('ebay_status', ['listed', 'offer_created']).or('available.eq.false,sold_at.not.is.null').limit(500);
    if (error) throw new Error('Could not read eBay listings to sync.');
    return (data || []) as ChannelCard[];
  },
  async newCardsToPrepare(since, limit) {
    const { data, error } = await serverDb().from('Card').select(CARD_COLUMNS).eq('available', true).is('sold_at', null)
      .is('ebay_status', null).is('ebay_error', null).neq('id', 'demo-gardevoir-ex').gte('createdAt', since).order('createdAt').limit(limit);
    if (error) throw new Error('Could not read new cards to prepare for eBay.');
    return (data || []) as ChannelCard[];
  },
};

export async function getSettings(): Promise<EbaySettings & { postage_label: string | null; returns_label: string | null; sync_enabled: boolean; auto_prepare: boolean; auto_prepare_since: string; last_sync_at: string | null; last_sync_summary: any }> {
  const { data, error } = await serverDb().from('ebay_settings').select('fulfillment_policy_id,payment_policy_id,return_policy_id,location_key,postage_label,returns_label,sync_enabled,auto_prepare,auto_prepare_since,last_order_sync,last_sync_at,last_sync_summary').eq('id', true).single();
  if (error) throw new Error('eBay settings storage is not installed yet (database migration).');
  return data as any;
}
export async function saveSettings(patch: Record<string, unknown>) {
  const { error } = await serverDb().from('ebay_settings').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', true);
  if (error) throw new Error('Could not save eBay settings.');
}
