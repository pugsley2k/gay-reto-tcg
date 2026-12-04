'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import s from './ChannelsHub.module.css';
import { buildTitle, CARD_CONDITION, imagesFor } from '@/lib/channels/ebay-listing';
import { normCondition } from '@/lib/channels/util';

type Card = {
  id: string; name: string; set: string | null; number: string | null; language: string | null; condition: string | null; holo_type: string | null; finish: string | null; rarity: string | null;
  price: number | null; available: boolean; sold_at: string | null; sold_channel: string | null; image_url: string | null; front_image_url: string | null; back_image_url: string | null; scan_url: string | null;
  vinted_item_id: string | null; vinted_removed_at: string | null; ebay_offer_id: string | null; ebay_listing_id: string | null; ebay_price: number | null; ebay_status: string | null; createdAt: string;
  card_sales?: { order_id: string }[];
};
type Settings = { fulfillment_policy_id: string | null; payment_policy_id: string | null; return_policy_id: string | null; location_key: string | null; postage_label: string | null; returns_label: string | null; sync_enabled: boolean; last_sync_at: string | null; last_sync_summary: any; error?: string };
type Connection = { appSaved: boolean; appId: string | null; connected: boolean; expiresAt: string | null };
type Data = { cards: Card[]; sales: Card[]; settings: Settings; connection: Connection };
type Price = { suggested: number | null; confidence: string; sources: Record<string, number | null>; ebayCount: number; notes: string[] };
type Option = { id: string; name: string; detail?: string };
type Tab = 'stock' | 'ebay' | 'pricing' | 'sales';

const money = (p: number | null | undefined) => (p == null ? '—' : `£${Number(p).toFixed(2)}`);
const pounds = (pence: number | null | undefined) => (pence == null ? null : pence / 100);
const when = (v: string | null) => (v ? new Date(v).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const thumb = (c: Card) => imagesFor(c)[0] || c.image_url || '';
const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function api(body?: Record<string, unknown>) {
  const res = await fetch('/api/admin/channels', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Request failed.');
  return json;
}

function Badge({ c }: { c: Card }) {
  const out: React.ReactNode[] = [<span key="site" className={s.badge}>Site</span>];
  if (c.vinted_item_id) out.push(<span key="v" className={s.badge}>Vinted</span>);
  if (c.ebay_status === 'listed') out.push(<span key="e" className={`${s.badge} ${s.live}`}>eBay {money(pounds(c.ebay_price))}</span>);
  else if (c.ebay_status === 'offer_created') out.push(<span key="e" className={`${s.badge} ${s.wait}`}>eBay: waiting</span>);
  return <span className={s.badges}>{out}</span>;
}

export default function ChannelsHub() {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<Tab>('stock');
  const [error, setError] = useState(''); const [message, setMessage] = useState(''); const [busy, setBusy] = useState('');
  const [batch, setBatch] = useState<string[]>([]);

  const load = useCallback(async () => { try { setData(await api()); setError(''); } catch (e) { setError(e instanceof Error ? e.message : 'Could not load Channels.'); } }, []);
  useEffect(() => {
    void load();
    const q = new URLSearchParams(window.location.search);
    const t = q.get('tab'); if (t === 'ebay' || t === 'pricing' || t === 'sales') setTab(t);
    const e = q.get('ebay');
    if (e === 'connected') setMessage('eBay connected. Choose your postage, payment and returns policies below.');
    if (e === 'declined') setError('eBay sign-in was cancelled.');
    if (e === 'expired') setError('That sign-in link expired. Click Connect eBay again.');
    if (e === 'failed') setError('eBay did not accept the sign-in. Check the app keys and try Connect again.');
    if (e) window.history.replaceState(null, '', '/admin/channels' + (t ? `?tab=${t}` : ''));
  }, [load]);

  async function act(key: string, body: Record<string, unknown>, reload = true) {
    setBusy(key); setError(''); setMessage('');
    try { const r = await api(body); if (r.message) setMessage(r.message); if (reload) await load(); return r; }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not complete that.'); return null; }
    finally { setBusy(''); }
  }

  const byId = useMemo(() => new Map((data?.cards || []).map((c) => [c.id, c])), [data]);
  const counts = useMemo(() => {
    const cards = data?.cards || [];
    return { stock: cards.filter((c) => c.available).length, live: cards.filter((c) => c.ebay_status === 'listed').length, waiting: cards.filter((c) => c.ebay_status === 'offer_created').length,
      todo: (data?.sales || []).filter((c) => needsVintedRemoval(c)).length };
  }, [data]);

  return <section className={s.hub} aria-labelledby="channels-title">
    <div className={s.heading}><div><p className={s.eyebrow}>Seller Studio / Channels</p><h2 id="channels-title">Channels</h2><p>Your stock across the website, Vinted and eBay, in one place.</p></div>
      <span className={s.syncPill}>{data?.connection.connected ? (data.settings.sync_enabled ? `eBay sync on · last ${when(data.settings.last_sync_at)}` : 'eBay sync paused') : 'eBay not connected'}</span></div>
    <nav className={s.tabs} aria-label="Channels sections">
      {([['stock', `Stock (${counts.stock})`], ['ebay', `eBay${counts.waiting ? ` · ${counts.waiting} waiting` : ''}`], ['pricing', 'Pricing'], ['sales', `Sales${counts.todo ? ` · ${counts.todo} to do` : ''}`]] as [Tab, string][]).map(([k, label]) =>
        <button key={k} type="button" className={s.tab} aria-pressed={tab === k} onClick={() => setTab(k)}>{label}</button>)}
    </nav>
    {error && <p className={s.error} role="alert">{error}</p>}
    {message && <p className={s.message} role="status">{message}</p>}
    {!data && !error && <p role="status">Loading your stock…</p>}
    {data && tab === 'stock' && <Stock cards={data.cards} batch={batch} setBatch={setBatch} goEbay={() => setTab('ebay')} />}
    {data && tab === 'ebay' && <Ebay data={data} byId={byId} batch={batch} setBatch={setBatch} act={act} busy={busy} setMessage={setMessage} setError={setError} reload={load} />}
    {data && tab === 'pricing' && <Pricing cards={data.cards.filter((c) => c.available)} act={act} busy={busy} />}
    {data && tab === 'sales' && <Sales data={data} act={act} busy={busy} />}
  </section>;
}

/* ---------- Stock ---------- */
function Stock({ cards, batch, setBatch, goEbay }: { cards: Card[]; batch: string[]; setBatch: (b: string[]) => void; goEbay: () => void }) {
  const [q, setQ] = useState(''); const [where, setWhere] = useState('all'); const [lang, setLang] = useState('all');
  const [sort, setSort] = useState<'newest' | 'low' | 'high'>('newest');
  const shown = cards.filter((c) => c.available)
    .filter((c) => !q || `${c.name} ${c.set} ${c.number}`.toLowerCase().includes(q.toLowerCase()))
    .filter((c) => lang === 'all' || (c.language || 'English') === lang)
    .filter((c) => where === 'all' || (where === 'not-ebay' ? !c.ebay_status || c.ebay_status === 'withdrawn' : where === 'ebay' ? c.ebay_status === 'listed' : where === 'waiting' ? c.ebay_status === 'offer_created' : where === 'no-vinted' ? !c.vinted_item_id : true))
    .sort((a, b) => sort === 'newest' ? 0 : sort === 'low' ? (a.price ?? 0) - (b.price ?? 0) : (b.price ?? 0) - (a.price ?? 0));
  const langs = [...new Set(cards.map((c) => c.language || 'English'))];
  const sel = new Set(batch);
  const selectable = shown.filter((c) => !c.ebay_status || c.ebay_status === 'withdrawn');
  const last = useRef<string | null>(null);
  // Click toggles one card; shift-click selects (or clears) every listable card between the last click and this one.
  const pick = (id: string, shift: boolean) => {
    const on = !sel.has(id);
    const from = shift && last.current ? shown.findIndex((c) => c.id === last.current) : -1;
    const to = shown.findIndex((c) => c.id === id);
    const ids = from >= 0 && to >= 0 ? shown.slice(Math.min(from, to), Math.max(from, to) + 1).filter((c) => !c.ebay_status || c.ebay_status === 'withdrawn').map((c) => c.id) : [id];
    setBatch(on ? [...new Set([...batch, ...ids])] : batch.filter((x) => !ids.includes(x)));
    last.current = id;
  };
  return <div>
    <div className={s.toolbar}>
      <input type="search" placeholder="Search name, set or number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search stock" />
      <select value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Filter by channel">
        <option value="all">All channels</option><option value="not-ebay">Not on eBay</option><option value="waiting">Waiting to publish on eBay</option><option value="ebay">Live on eBay</option><option value="no-vinted">Not on Vinted</option>
      </select>
      <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Filter by language"><option value="all">All languages</option>{langs.map((l) => <option key={l}>{l}</option>)}</select>
      <select value={sort} onChange={(e) => setSort(e.target.value as 'newest' | 'low' | 'high')} aria-label="Sort stock">
        <option value="newest">Newest first</option><option value="low">Price: low to high</option><option value="high">Price: high to low</option>
      </select>
      <span className={s.spacer} />
      <button type="button" onClick={() => setBatch([...new Set([...batch, ...selectable.map((c) => c.id)])])} disabled={!selectable.length}>Select all {selectable.length} shown</button>
      {batch.length > 0 && <button type="button" onClick={() => { setBatch([]); last.current = null; }}>Clear selection</button>}
      <button type="button" className={s.primary} disabled={!batch.length} onClick={goEbay}>List {batch.length || ''} on eBay →</button>
    </div>
    <p className={s.muted}>{shown.length} cards · tip: click one card, then shift-click another to select everything in between</p>
    <ul className={s.grid}>
      {shown.map((c) => {
        const can = !c.ebay_status || c.ebay_status === 'withdrawn';
        return <li key={c.id} className={`${s.tile} ${sel.has(c.id) ? s.selected : ''}`}>
          <label onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}>
            {can && <input type="checkbox" checked={sel.has(c.id)} onChange={() => {}} onClick={(e) => pick(c.id, e.shiftKey)} aria-label={`Select ${c.name}`} />}
            {thumb(c) ? <img src={thumb(c)} alt="" loading="lazy" /> : <div className={s.noimg}>No photo</div>}
            <strong>{c.name}</strong>
            <small>{c.set} · {c.number}{c.language && c.language !== 'English' ? ` · ${c.language}` : ''}</small>
            <span className={s.tileFoot}><b>{money(pounds(c.price))}</b><Badge c={c} /></span>
          </label>
        </li>;
      })}
    </ul>
  </div>;
}

/* ---------- eBay ---------- */
type Row = { id: string; price: string; result?: Price | null; state?: 'pricing' | 'pushing' | 'done' | 'error'; note?: string };
function Ebay({ data, byId, batch, setBatch, act, busy, setMessage, setError, reload }: { data: Data; byId: Map<string, Card>; batch: string[]; setBatch: (b: string[]) => void; act: (k: string, b: Record<string, unknown>, r?: boolean) => Promise<any>; busy: string; setMessage: (m: string) => void; setError: (m: string) => void; reload: () => Promise<void> }) {
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [running, setRunning] = useState('');
  const [status, setStatus] = useState(''); // shown right by the Send button, since the page message is off-screen on long batches
  const waiting = data.cards.filter((c) => c.ebay_status === 'offer_created');
  const live = data.cards.filter((c) => c.ebay_status === 'listed');
  const ready = data.connection.connected && !!(data.settings.fulfillment_policy_id && data.settings.payment_policy_id && data.settings.return_policy_id && data.settings.location_key);
  const batchCards = batch.map((id) => byId.get(id)).filter((c): c is Card => !!c && (!c.ebay_status || c.ebay_status === 'withdrawn'));
  const setRow = (id: string, r: Partial<Row>) => setRows((all) => ({ ...all, [id]: { ...(all[id] || { id, price: '' }), ...r } }));

  useEffect(() => { // default each row's price to the site price until priced
    setRows((all) => { const next = { ...all }; for (const c of batchCards) if (!next[c.id]) next[c.id] = { id: c.id, price: pounds(c.price)?.toFixed(2) || '' }; return next; });
  }, [batch]); // eslint-disable-line react-hooks/exhaustive-deps

  async function priceAll() {
    setRunning('price'); setError('');
    for (const group of chunk(batchCards.map((c) => c.id), 5)) {
      group.forEach((id) => setRow(id, { state: 'pricing' }));
      try {
        const r = await api({ action: 'price', ids: group });
        for (const x of r.results) setRow(x.id, { result: x.result, state: undefined, ...(x.result?.suggested ? { price: x.result.suggested.toFixed(2) } : {}) });
      } catch (e) { group.forEach((id) => setRow(id, { state: 'error', note: e instanceof Error ? e.message : 'Pricing failed' })); }
    }
    setRunning('');
  }
  async function pushAll() {
    const cards = batchCards; if (!cards.length) return;
    setRunning('push'); setError(''); setMessage(''); setStatus(''); let ok = 0;
    const failed: string[] = []; const errors: string[] = [];
    for (const [i, c] of cards.entries()) {
      setStatus(`Sending ${i + 1} of ${cards.length}…`);
      setRow(c.id, { state: 'pushing', note: '' });
      try { await api({ action: 'push', id: c.id, price: rows[c.id]?.price }); setRow(c.id, { state: 'done', note: 'Ready to publish' }); ok++; }
      catch (e) { const msg = e instanceof Error ? e.message : 'Failed'; failed.push(c.id); errors.push(`${c.name}: ${msg}`); setRow(c.id, { state: 'error', note: msg }); }
    }
    setRunning('');
    const summary = ok ? `${ok} of ${cards.length} sent — they're under "Waiting to publish" below (not live yet).` : `None of the ${cards.length} card(s) went to eBay.`;
    setStatus(failed.length ? `${summary} ${failed.length} failed — see the reasons on each card.` : summary);
    if (errors.length) setError(errors.join(' · ')); else setMessage(summary);
    setBatch(failed); // keep only the failures, with their reasons, so nothing silently disappears
    await reload();
  }
  async function publishAll(cards: Card[]) {
    setRunning('publish'); let ok = 0; const errors: string[] = [];
    for (const c of cards) { try { await api({ action: 'publish', id: c.id }); ok++; } catch (e) { errors.push(`${c.name}: ${e instanceof Error ? e.message : 'failed'}`); } }
    setRunning(''); setMessage(`${ok}/${cards.length} now live on eBay.`); if (errors.length) setError(errors.join(' · ')); await reload();
  }

  return <div className={s.ebay}>
    <EbaySettings data={data} act={act} busy={busy} />
    {ready && <>
      <section className={s.panel}>
        <div className={s.sectionHead}><h3>New batch</h3><span className={s.muted}>{batchCards.length ? `${batchCards.length} card(s)` : 'Pick cards in Stock, or use a quick pick'}</span></div>
        <div className={s.toolbar}>
          <button type="button" onClick={() => setBatch(data.cards.filter((c) => c.available && (!c.ebay_status || c.ebay_status === 'withdrawn') && c.language === 'Japanese').slice(0, 10).map((c) => c.id))}>Quick pick: 10 newest Japanese</button>
          <button type="button" onClick={() => setBatch(data.cards.filter((c) => c.available && (!c.ebay_status || c.ebay_status === 'withdrawn') && (c.price ?? 0) >= 300).slice(0, 10).map((c) => c.id))}>10 newest £3+</button>
          <span className={s.spacer} />
          {!!batchCards.length && <><button type="button" onClick={() => setBatch([])}>Clear</button>
            <button type="button" onClick={() => void priceAll()} disabled={!!running}>{running === 'price' ? 'Checking prices…' : 'Check prices'}</button>
            <button type="button" className={s.primary} onClick={() => void pushAll()} disabled={!!running} title={running === 'price' ? 'Wait for the price check to finish' : undefined}>{running === 'push' ? 'Sending to eBay…' : running === 'price' ? 'Checking prices first…' : `Send ${batchCards.length} to eBay (not live)`}</button></>}
        </div>
        {status && <p className={s.muted} role="status" aria-live="polite">{status}</p>}
        <ul className={s.previewList}>{batchCards.map((c) => <Preview key={c.id} c={c} price={Number(rows[c.id]?.price) || null} settings={data.settings} aside={
          <div className={s.rowCtl}>
            <label>eBay price £<input inputMode="decimal" value={rows[c.id]?.price ?? ''} onChange={(e) => setRow(c.id, { price: e.target.value })} aria-label={`eBay price for ${c.name}`} /></label>
            <small>Site/Vinted {money(pounds(c.price))}</small>
            {rows[c.id]?.result && <small className={rows[c.id]!.result!.confidence === 'high' ? s.okText : s.warnText}>Confidence {rows[c.id]!.result!.confidence} · eBay {money(rows[c.id]!.result!.sources.ebay)} ({rows[c.id]!.result!.ebayCount}) · Cardmarket {money(rows[c.id]!.result!.sources.cardmarket)}</small>}
            {rows[c.id]?.state === 'pricing' && <small>Checking…</small>}{rows[c.id]?.state === 'pushing' && <small>Sending…</small>}
            {!rows[c.id]?.note && Number(rows[c.id]?.price) > 0 && Number(rows[c.id]?.price) < 0.99 && <small className={s.warnText}>eBay won't take less than £0.99 — raise the price or remove this card.</small>}
            {rows[c.id]?.note && <small className={rows[c.id]?.state === 'error' ? s.warnText : s.okText}>{rows[c.id]?.note}</small>}
            <button type="button" onClick={() => setBatch(batch.filter((x) => x !== c.id))}>Remove</button>
          </div>} />)}</ul>
      </section>
      <section className={s.panel}>
        <div className={s.sectionHead}><h3>Waiting to publish ({waiting.length})</h3>{!!waiting.length && <button type="button" className={s.primary} disabled={!!running} onClick={() => void publishAll(waiting)}>{running === 'publish' ? 'Publishing…' : `Publish all ${waiting.length}`}</button>}</div>
        <p className={s.muted}>These are on eBay's side but not visible to buyers yet — this list is your drafts screen.</p>
        <ul className={s.previewList}>{waiting.map((c) => <Preview key={c.id} c={c} price={pounds(c.ebay_price)} settings={data.settings} aside={
          <div className={s.rowCtl}><button type="button" className={s.primary} disabled={!!running || busy === `pub-${c.id}`} onClick={() => void act(`pub-${c.id}`, { action: 'publish', id: c.id })}>Publish</button>
            <button type="button" disabled={busy === `wd-${c.id}`} onClick={() => void act(`wd-${c.id}`, { action: 'withdraw', id: c.id })}>Discard</button></div>} />)}</ul>
      </section>
      <section className={s.panel}>
        <div className={s.sectionHead}><h3>Live on eBay ({live.length})</h3></div>
        <ul className={s.rows}>{live.map((c) => <li key={c.id}><img src={thumb(c)} alt="" /><span><strong>{c.name}</strong><small>{c.set} · {c.number}</small></span><b>{money(pounds(c.ebay_price))}</b>
          <a href={`https://www.ebay.co.uk/itm/${c.ebay_listing_id}`} target="_blank" rel="noreferrer">View ↗</a>
          <button type="button" disabled={busy === `wd-${c.id}`} onClick={() => void act(`wd-${c.id}`, { action: 'withdraw', id: c.id })}>End listing</button></li>)}</ul>
      </section>
    </>}
  </div>;
}

function Preview({ c, price, settings, aside }: { c: Card; price: number | null; settings: Settings; aside: React.ReactNode }) {
  const imgs = imagesFor(c);
  return <li className={s.preview}>
    <div className={s.gallery}>{imgs.length ? imgs.slice(0, 3).map((u, i) => <img key={u} src={u} alt="" className={i === 0 ? s.mainImg : ''} />) : <div className={s.noimg}>No photo — can't list</div>}</div>
    <div className={s.previewInfo}>
      <h4>{buildTitle(c)}</h4>
      <p className={s.bigPrice}>{money(price)}</p>
      <p><b>Condition:</b> Ungraded – {CARD_CONDITION[normCondition(c.condition)].label}</p>
      {settings.postage_label && <p><b>Postage:</b> {settings.postage_label}</p>}
      {settings.returns_label && <p><b>Returns:</b> {settings.returns_label}</p>}
      {imgs.length < 2 && <p className={s.warnText}>Only one photo — buyers like to see the back.</p>}
    </div>
    {aside}
  </li>;
}

function EbaySettings({ data, act, busy }: { data: Data; act: (k: string, b: Record<string, unknown>, r?: boolean) => Promise<any>; busy: string }) {
  const { connection, settings } = data;
  const [keys, setKeys] = useState({ appId: '', certId: '', ruName: '' });
  const [opts, setOpts] = useState<{ fulfillment: Option[]; payment: Option[]; returns: Option[]; locations: Option[] } | null>(null);
  const [form, setForm] = useState({ fulfillment_policy_id: settings.fulfillment_policy_id || '', payment_policy_id: settings.payment_policy_id || '', return_policy_id: settings.return_policy_id || '', location_key: settings.location_key || '', postage_label: settings.postage_label || '', returns_label: settings.returns_label || '' });
  const [loc, setLoc] = useState({ city: 'Caerphilly', region: 'Wales' });
  const [open, setOpen] = useState(!connection.connected || !settings.location_key);
  useEffect(() => { if (connection.connected && open) void act('opts', { action: 'options' }, false).then((r) => r && setOpts(r)); }, [connection.connected, open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!connection.appSaved || !connection.connected) return <section className={s.panel}>
    <h3>Connect eBay</h3>
    {!connection.appSaved ? <>
      <p className={s.muted}>One-time setup. Copy these from developer.ebay.com → Application Keys (Production). They're stored encrypted.</p>
      <form className={s.form} onSubmit={(e) => { e.preventDefault(); void act('app', { action: 'save-app', ...keys }); }}>
        <label>App ID (Client ID)<input value={keys.appId} onChange={(e) => setKeys({ ...keys, appId: e.target.value })} autoComplete="off" required /></label>
        <label>Cert ID (Client Secret)<input type="password" value={keys.certId} onChange={(e) => setKeys({ ...keys, certId: e.target.value })} autoComplete="off" required /></label>
        <label>RuName<input value={keys.ruName} onChange={(e) => setKeys({ ...keys, ruName: e.target.value })} placeholder="Gareth_Pugsley-GarethPu-Claude-…" autoComplete="off" required /></label>
        <button type="submit" className={s.primary} disabled={busy === 'app'}>Save keys</button>
      </form></> : <>
      <p className={s.muted}>App keys saved ({connection.appId}). Sign in with your eBay seller account — you'll come straight back here.</p>
      <button type="button" className={s.primary} disabled={busy === 'connect'} onClick={() => void act('connect', { action: 'connect' }, false).then((r) => { if (r?.url) window.location.href = r.url; })}>Connect eBay</button></>}
  </section>;

  return <section className={s.panel}>
    <div className={s.sectionHead}><h3>eBay settings</h3><span className={s.okText}>Connected · renews by {when(connection.expiresAt)}</span>
      <button type="button" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Edit settings'}</button></div>
    <div className={s.toolbar}>
      <label className={s.check}><input type="checkbox" checked={settings.sync_enabled} onChange={(e) => void act('sync-toggle', { action: 'save-settings', sync_enabled: e.target.checked })} /> Sync every 15 minutes</label>
      <span className={s.muted}>Last sync {when(settings.last_sync_at)}{settings.last_sync_summary?.error ? ` — ${settings.last_sync_summary.error}` : ''}</span>
      <span className={s.spacer} />
      <button type="button" disabled={busy === 'sync'} onClick={() => void act('sync', { action: 'sync' })}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
    </div>
    {open && <form className={s.form} onSubmit={(e) => { e.preventDefault(); void act('settings', { action: 'save-settings', ...form }); }}>
      {!opts && <p className={s.muted}>Loading your eBay policies…</p>}
      {opts && <>
        <label>Postage policy<select value={form.fulfillment_policy_id} onChange={(e) => { const o = opts.fulfillment.find((x) => x.id === e.target.value); setForm({ ...form, fulfillment_policy_id: e.target.value, postage_label: form.postage_label || o?.name || '' }); }} required><option value="">Choose…</option>{opts.fulfillment.map((o) => <option key={o.id} value={o.id}>{o.name}{o.detail ? ` (${o.detail})` : ''}</option>)}</select></label>
        <label>Payment policy<select value={form.payment_policy_id} onChange={(e) => setForm({ ...form, payment_policy_id: e.target.value })} required><option value="">Choose…</option>{opts.payment.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select><small>Use eBay Managed Payments — PayPal-only policies no longer work on eBay UK.</small></label>
        <label>Returns policy<select value={form.return_policy_id} onChange={(e) => { const o = opts.returns.find((x) => x.id === e.target.value); setForm({ ...form, return_policy_id: e.target.value, returns_label: o?.detail || form.returns_label }); }} required><option value="">Choose…</option>{opts.returns.map((o) => <option key={o.id} value={o.id}>{o.name}{o.detail ? ` (${o.detail})` : ''}</option>)}</select></label>
        <label>Item location{opts.locations.length ? <select value={form.location_key} onChange={(e) => setForm({ ...form, location_key: e.target.value })} required><option value="">Choose…</option>{opts.locations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
          : <span className={s.inline}><input value={loc.city} onChange={(e) => setLoc({ ...loc, city: e.target.value })} aria-label="Town" /><input value={loc.region} onChange={(e) => setLoc({ ...loc, region: e.target.value })} aria-label="Region" /><button type="button" onClick={() => void act('loc', { action: 'create-location', ...loc })}>Create location</button></span>}</label>
        <label>Postage shown in previews<input value={form.postage_label} onChange={(e) => setForm({ ...form, postage_label: e.target.value })} placeholder="Royal Mail 2nd Class £1.00" /></label>
        <label>Returns shown in previews<input value={form.returns_label} onChange={(e) => setForm({ ...form, returns_label: e.target.value })} placeholder="14 day returns" /></label>
        <button type="submit" className={s.primary} disabled={busy === 'settings'}>Save settings</button>
      </>}
      <button type="button" className={s.danger} onClick={() => { if (window.confirm('Disconnect eBay? Live listings stay on eBay, but sync stops.')) void act('disc', { action: 'disconnect' }); }}>Disconnect eBay</button>
    </form>}
  </section>;
}

/* ---------- Pricing ---------- */
function Pricing({ cards, act, busy }: { cards: Card[]; act: (k: string, b: Record<string, unknown>, r?: boolean) => Promise<any>; busy: string }) {
  const [lang, setLang] = useState('all'); const [limit, setLimit] = useState(40);
  const [res, setRes] = useState<Record<string, { result: Price | null; flag: string }>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [show, setShow] = useState('flagged');
  const scope = cards.filter((c) => lang === 'all' || (c.language || 'English') === lang).slice(0, limit);
  async function run() {
    const ids = scope.map((c) => c.id); setProgress({ done: 0, total: ids.length });
    for (const g of chunk(ids, 5)) {
      try { const r = await api({ action: 'price', ids: g }); setRes((all) => ({ ...all, ...Object.fromEntries(r.results.map((x: any) => [x.id, { result: x.result, flag: x.flag }])) })); } catch { /* keep going */ }
      setProgress((p) => p && { ...p, done: Math.min(p.total, p.done + g.length) });
    }
  }
  const checked = cards.filter((c) => res[c.id]);
  const list = checked.filter((c) => show === 'all' || (show === 'flagged' ? ['UNDER', 'OVER'].includes(res[c.id].flag) : res[c.id].flag === show));
  const under = checked.filter((c) => res[c.id].flag === 'UNDER').length, over = checked.filter((c) => res[c.id].flag === 'OVER').length;
  return <div>
    <section className={s.panel}>
      <p className={s.muted}>Prices each card from eBay UK listings, your Vinted comps and Cardmarket, then flags anything more than 15% under or 20% over. Nothing changes until you press Use.</p>
      <div className={s.toolbar}>
        <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language"><option value="all">All languages</option><option>English</option><option>Japanese</option><option>Korean</option></select>
        <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} aria-label="How many"><option value={20}>Newest 20</option><option value={40}>Newest 40</option><option value={100}>Newest 100</option><option value={1000}>All {cards.length}</option></select>
        <button type="button" className={s.primary} disabled={!!progress && progress.done < progress.total} onClick={() => void run()}>{progress && progress.done < progress.total ? `Checking ${progress.done}/${progress.total}…` : `Check ${scope.length} prices`}</button>
        {progress && <progress value={progress.done} max={progress.total} />}
      </div>
    </section>
    {!!checked.length && <section className={s.panel}>
      <div className={s.toolbar}><strong>{checked.length} checked · {under} too low · {over} too high</strong><span className={s.spacer} />
        <select value={show} onChange={(e) => setShow(e.target.value)} aria-label="Show"><option value="flagged">Flagged only</option><option value="UNDER">Too low</option><option value="OVER">Too high</option><option value="all">All</option></select></div>
      <table className={s.table}><thead><tr><th /><th>Card</th><th>Now</th><th>Suggested</th><th>Confidence</th><th>eBay UK</th><th>Vinted</th><th>Cardmarket</th><th /></tr></thead>
        <tbody>{list.map((c) => { const r = res[c.id]; const p = r.result; return <tr key={c.id} className={r.flag === 'UNDER' ? s.under : r.flag === 'OVER' ? s.over : ''}>
          <td><img src={thumb(c)} alt="" /></td><td><strong>{c.name}</strong><small>{c.set} · {c.number}{c.language && c.language !== 'English' ? ` · ${c.language}` : ''}</small></td>
          <td>{money(pounds(c.price))}</td><td><b>{money(p?.suggested)}</b> {r.flag && <span className={s.flag}>{r.flag === 'UNDER' ? 'too low' : r.flag === 'OVER' ? 'too high' : 'ok'}</span>}</td>
          <td>{p?.confidence || '—'}</td><td>{money(p?.sources.ebay)}{p?.ebayCount ? <small>{p.ebayCount} listings</small> : null}</td><td>{money(p?.sources.vinted)}</td><td>{money(p?.sources.cardmarket)}</td>
          <td>{p?.suggested && p.suggested * 100 !== c.price && <button type="button" disabled={busy === `price-${c.id}`} onClick={() => void act(`price-${c.id}`, { action: 'set-price', id: c.id, price: p.suggested })}>Use {money(p.suggested)}</button>}</td>
        </tr>; })}</tbody></table>
    </section>}
  </div>;
}

/* ---------- Sales ---------- */
function needsVintedRemoval(c: Card) {
  const elsewhere = c.sold_channel === 'ebay' || (c.card_sales?.length ?? 0) > 0;
  return elsewhere && !!c.vinted_item_id && !c.vinted_removed_at && c.sold_channel !== 'vinted';
}
function Sales({ data, act, busy }: { data: Data; act: (k: string, b: Record<string, unknown>, r?: boolean) => Promise<any>; busy: string }) {
  const [q, setQ] = useState('');
  const todo = data.sales.filter(needsVintedRemoval);
  const matches = q.length >= 2 ? data.cards.filter((c) => c.available && `${c.name} ${c.number}`.toLowerCase().includes(q.toLowerCase())).slice(0, 8) : [];
  const channel = (c: Card) => c.sold_channel === 'ebay' ? 'eBay' : c.sold_channel === 'vinted' ? 'Vinted' : (c.card_sales?.length ?? 0) > 0 ? 'Website' : 'Vinted / other';
  return <div>
    <section className={s.panel}>
      <div className={s.sectionHead}><h3>Remove from Vinted ({todo.length})</h3></div>
      <p className={s.muted}>Sold on eBay or the website but still listed on Vinted. Take each one down on Vinted, then tick it off.</p>
      {!todo.length ? <p>Nothing to do.</p> : <ul className={s.rows}>{todo.map((c) => <li key={c.id}><img src={thumb(c)} alt="" /><span><strong>{c.name}</strong><small>{c.set} · {c.number} · sold on {channel(c)} {when(c.sold_at)}</small></span>
        <a href={`https://www.vinted.co.uk/items/${c.vinted_item_id}`} target="_blank" rel="noreferrer">Open on Vinted ↗</a>
        <button type="button" className={s.primary} disabled={busy === `vr-${c.id}`} onClick={() => void act(`vr-${c.id}`, { action: 'vinted-removed', id: c.id })}>Done</button></li>)}</ul>}
    </section>
    <section className={s.panel}>
      <div className={s.sectionHead}><h3>Something sold on Vinted?</h3></div>
      <p className={s.muted}>Mark it here and it comes off the website and eBay straight away.</p>
      <input type="search" placeholder="Find the card (name or number)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a card sold on Vinted" />
      <ul className={s.rows}>{matches.map((c) => <li key={c.id}><img src={thumb(c)} alt="" /><span><strong>{c.name}</strong><small>{c.set} · {c.number} · {money(pounds(c.price))}</small></span><Badge c={c} />
        <button type="button" className={s.primary} disabled={busy === `sv-${c.id}`} onClick={() => { if (window.confirm(`Mark ${c.name} ${c.number} as sold on Vinted?`)) void act(`sv-${c.id}`, { action: 'sold-vinted', id: c.id }).then(() => setQ('')); }}>Sold on Vinted</button></li>)}</ul>
    </section>
    <section className={s.panel}>
      <div className={s.sectionHead}><h3>Recent sales</h3></div>
      <ul className={s.rows}>{data.sales.slice(0, 50).map((c) => <li key={c.id}><img src={thumb(c)} alt="" /><span><strong>{c.name}</strong><small>{c.set} · {c.number}</small></span><span className={s.badge}>{channel(c)}</span><b>{money(pounds(c.sold_channel === 'ebay' ? c.ebay_price : c.price))}</b><small>{when(c.sold_at)}</small></li>)}</ul>
    </section>
  </div>;
}
