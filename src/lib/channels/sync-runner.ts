import 'server-only';
import { connectionStatus } from './ebay-auth';
import { ebay } from './ebay-api';
import { autoPrepare, syncChannels } from './ebay-flow';
import { priceCard } from './pricing-sources';
import { getSettings, saveSettings, store } from './store';

export async function runEbaySync(trigger: 'schedule' | 'manual', { prepare = true }: { prepare?: boolean } = {}) {
  const [settings, status] = await Promise.all([getSettings(), connectionStatus()]);
  if (!status.connected) return { skipped: 'eBay is not connected.' };
  if (trigger === 'schedule' && !settings.sync_enabled) return { skipped: 'Background sync is switched off.' };
  const startedAt = new Date();
  const since = settings.last_order_sync || new Date(startedAt.getTime() - 30 * 864e5).toISOString();
  try {
    const r = await syncChannels({ store, api: ebay, since });
    let prep: { prepared: string[]; skipped: { id: string; reason: string }[] } | { error: string } = { prepared: [], skipped: [] };
    if (prepare && settings.auto_prepare) {
      prep = await autoPrepare({ store, api: ebay, settings, since: settings.auto_prepare_since, priceOf: async (c) => (await priceCard(c)).suggested, limit: 3 })
        .catch((e) => ({ error: e instanceof Error ? e.message : 'eBay preparation failed.' }));
    }
    const summary = { trigger, at: startedAt.toISOString(), soldOnEbay: r.soldOnEbay, withdrawn: r.withdrawn.length, failed: r.failed,
      prepared: 'prepared' in prep ? prep.prepared.length : 0, prepSkipped: 'skipped' in prep ? prep.skipped.length : 0, ...('error' in prep ? { prepError: prep.error } : {}) };
    // Overlap one hour so an order created during the run is never missed; marking sold is idempotent.
    await saveSettings({ last_order_sync: new Date(startedAt.getTime() - 3600e3).toISOString(), last_sync_at: startedAt.toISOString(), last_sync_summary: summary });
    return summary;
  } catch (e) {
    const summary = { trigger, at: startedAt.toISOString(), error: e instanceof Error ? e.message : 'Sync failed.' };
    await saveSettings({ last_sync_at: startedAt.toISOString(), last_sync_summary: summary }).catch(() => {});
    return summary;
  }
}
