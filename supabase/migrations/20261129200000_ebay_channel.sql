-- eBay as a second sales channel, managed from Seller Studio → Channels.
-- Additive only. The ebay_* Card columns were first added on 29 Nov 2026 for the local pricer; repeated here idempotently.

alter table public."Card"
  add column if not exists ebay_sku text,
  add column if not exists ebay_offer_id text,
  add column if not exists ebay_listing_id text,
  add column if not exists ebay_price integer check (ebay_price is null or ebay_price >= 0),
  add column if not exists ebay_status text check (ebay_status is null or ebay_status in ('offer_created','listed','withdrawn','sold')),
  add column if not exists ebay_updated_at timestamptz,
  add column if not exists sold_channel text check (sold_channel is null or sold_channel in ('website','vinted','ebay'));
create index if not exists card_ebay_status_idx on public."Card"(ebay_status) where ebay_status is not null;

-- One-row settings for the eBay connection (no secrets here: keys live encrypted in integration_credentials).
create table if not exists public.ebay_settings (
  id boolean primary key default true check (id),
  fulfillment_policy_id text,
  payment_policy_id text,
  return_policy_id text,
  location_key text,
  postage_label text,
  returns_label text,
  sync_enabled boolean not null default true,
  sync_token_hash text,
  last_order_sync timestamptz,
  last_sync_at timestamptz,
  last_sync_summary jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.ebay_settings enable row level security;
revoke all on public.ebay_settings from public, anon, authenticated;
grant all on public.ebay_settings to service_role;
insert into public.ebay_settings(id) values (true) on conflict do nothing;

-- Mark a card sold on another channel (eBay/Vinted), atomically and without fighting a website checkout.
-- Returns: 'sold' | 'already_sold' | 'reserved_conflict' (marked sold anyway; payment capture on the site will refuse it).
create or replace function public.mark_card_sold_elsewhere(p_id text, p_channel text, p_sold_at timestamptz default now(), p_actor text default null)
returns text language plpgsql security invoker set search_path = public as $$
declare c public."Card"%rowtype; held boolean;
begin
  if p_channel not in ('vinted','ebay') then raise exception 'Unknown channel'; end if;
  select * into c from public."Card" where id = p_id for update;
  if not found then raise exception 'Card not found'; end if;
  if c.sold_at is not null then return 'already_sold'; end if;
  held := exists(select 1 from public.checkout_reservations r join public.orders o on o.id = r.order_id
    where r.card_id = p_id and (o.checkout_state in ('capturing','payment_review')
      or (o.checkout_state = 'reserved' and o.reservation_expires_at > clock_timestamp())));
  update public."Card" set available = false, sold_at = coalesce(p_sold_at, now()), sold_channel = p_channel,
    ebay_status = case when p_channel = 'ebay' then 'sold' else ebay_status end, "updatedAt" = clock_timestamp()
  where id = p_id;
  insert into public.agent_events(actor_id, title, detail) values (p_actor,
    case when p_channel = 'ebay' then 'Sold on eBay' else 'Sold on Vinted' end,
    c.name || ' ' || coalesce(c.number, '') || case when held then ' — it was in a website checkout at the same time; check that order.' else '' end);
  return case when held then 'reserved_conflict' else 'sold' end;
end $$;
revoke all on function public.mark_card_sold_elsewhere(text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.mark_card_sold_elsewhere(text, text, timestamptz, text) to service_role;

-- Background sync every 15 minutes: Supabase calls the site's /api/internal/ebay-sync with a private token.
-- The token itself sits in Vault; the site only stores its SHA-256 hash in ebay_settings.
create extension if not exists pg_cron;
create extension if not exists pg_net;
do $$
declare token text;
begin
  if not exists (select 1 from vault.secrets where name = 'ebay_sync_token') then
    token := encode(extensions.gen_random_bytes(32), 'hex');
    perform vault.create_secret(token, 'ebay_sync_token', 'Bearer token for /api/internal/ebay-sync');
    update public.ebay_settings set sync_token_hash = encode(extensions.digest(token, 'sha256'), 'hex') where id;
  end if;
end $$;
select cron.unschedule(jobid) from cron.job where jobname = 'ebay-sync';
select cron.schedule('ebay-sync', '*/15 * * * *', $cron$
  select net.http_get(
    url := 'https://www.gayretrotcg.com/api/internal/ebay-sync',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'ebay_sync_token')),
    timeout_milliseconds := 55000)
  where exists (select 1 from public.ebay_settings where id and sync_enabled);
$cron$);

-- "Remove from Vinted" to-do: set when the owner confirms the Vinted listing is gone after a sale elsewhere.
alter table public."Card" add column if not exists vinted_removed_at timestamptz;

-- Auto-prepare: new cards added after auto_prepare_since get an unpublished eBay offer during sync.
alter table public.ebay_settings
  add column if not exists auto_prepare boolean not null default true,
  add column if not exists auto_prepare_since timestamptz not null default now();
alter table public."Card" add column if not exists ebay_error text;
