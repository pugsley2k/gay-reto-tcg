# Channels: stock, eBay and sales

`/admin/channels` (Seller Studio → Channels) manages stock across the website, Vinted and eBay. It's protected by the same Clerk admin role as the rest of Seller Studio.

## Tabs
- **Stock:** every available card, with its photo, site price and channel badges (Site, Vinted, eBay live or waiting). Filter the list, then select cards to send to eBay.
- **eBay:** connect the account and choose its policies. Then build a batch: Check prices, edit any price, Send to eBay (creates unpublished offers), Publish. "Waiting to publish" works as the drafts screen. You can end live listings here too.
- **Pricing:** re-prices stock from eBay UK (P30 of cleaned asking prices), Vinted comps and Cardmarket, using weights tuned on the 29 Nov 2026 backtest. It flags cards more than 15% too low or 20% too high. "Use" updates the site price through `edit_inventory_card`, which respects checkout reservations.
- **Sales:**
  - a "Remove from Vinted" to-do list for cards sold on eBay or the website that still have a Vinted ID
  - a "Sold on Vinted" button, which marks the card sold and pulls it from eBay
  - recent sales, labelled by channel

## eBay connection
- **Keys:** the App ID, Cert ID and RuName are entered once in the page. They're stored AES-GCM encrypted in `integration_credentials` (`ebay-app`) using `INTEGRATION_ENCRYPTION_KEY`, the same as Royal Mail.
- **Sign-in:** Connect sends the seller to eBay. The RuName's *auth accepted URL* must be `https://www.gayretrotcg.com/api/admin/channels/ebay-callback`. The callback checks an HttpOnly state cookie, then stores the refresh token (`ebay-user`), which lasts about 18 months.
- **Settings:** postage, payment and returns policy IDs and the item location live in `ebay_settings`. No secrets are stored there.

## Background sync
Supabase `pg_cron` job `ebay-sync` runs every 15 minutes and calls `/api/internal/ebay-sync` through `pg_net`. Its bearer token is held in Vault (`ebay_sync_token`). The site stores only its SHA-256 hash (`ebay_settings.sync_token_hash`), so no Vercel environment variable is needed.

Each sync does two things:
1. It reads eBay orders since the last sync, with a one-hour overlap. Each `GRT-<card id>` SKU it finds goes through `mark_card_sold_elsewhere`: the row is locked, the card is marked sold with `sold_channel='ebay'`, an activity event is logged, and any clash with a live website checkout is flagged.
2. It withdraws eBay listings for cards that are now unavailable or sold elsewhere.

3. **Auto-prepare** (on by default): up to 3 new cards per run go from your stock to "Waiting to publish". These are cards added after the switch was turned on, which are available, unsold and not yet on eBay. Each one is priced by the engine, falling back to the site price, and sent to eBay unpublished. Nothing goes live until you click Publish. Cards that can't be prepared (for example, no photo) get an `ebay_error`, show under "Couldn't prepare automatically", and aren't retried until you click Retry.

Turn sync or auto-prepare off with the checkboxes in eBay settings.

## Migration
`supabase/migrations/20261129200000_ebay_channel.sql` is additive. It adds the `Card.ebay_*` columns plus `sold_channel` and `vinted_removed_at`, the `ebay_settings` table, the `mark_card_sold_elsewhere` function, the `pg_cron`/`pg_net` extensions, the Vault token and the cron job. It was applied to production on 29 Nov 2026.

## Tests
`npm run test:channels` covers auto-prepare, pricing blends, eBay listing cleaning, listing payloads, and push/publish/withdraw/sync against fakes.
