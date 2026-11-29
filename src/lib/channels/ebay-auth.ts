import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { serverDb } from '../server-db';

// Same AES-256-GCM scheme and key as the Royal Mail connection (INTEGRATION_ENCRYPTION_KEY).
function masterKey() { const key = process.env.INTEGRATION_ENCRYPTION_KEY; if (!key || !/^[a-f0-9]{64}$/i.test(key)) throw new Error('Secure integration storage is not configured.'); return Buffer.from(key, 'hex'); }
function encrypt(value: string) { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', masterKey(), iv); const body = Buffer.concat([c.update(value, 'utf8'), c.final()]); return [iv, c.getAuthTag(), body].map((p) => p.toString('base64')).join(':'); }
function decrypt(value: string) { const [iv, tag, body] = value.split(':').map((p) => Buffer.from(p, 'base64')); const d = createDecipheriv('aes-256-gcm', masterKey(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(body), d.final()]).toString('utf8'); }

async function readSecret<T>(id: string): Promise<T | null> {
  const { data, error } = await serverDb().from('integration_credentials').select('encrypted_value').eq('id', id).maybeSingle();
  if (error) throw new Error('Could not read the eBay connection.');
  return data ? JSON.parse(decrypt(data.encrypted_value)) as T : null;
}
async function writeSecret(id: string, value: unknown) {
  const { error } = await serverDb().from('integration_credentials').upsert({ id, encrypted_value: encrypt(JSON.stringify(value)), updated_at: new Date().toISOString() });
  if (error) throw new Error('Could not save the eBay connection.');
}

export type EbayApp = { appId: string; certId: string; ruName: string };
type EbayUser = { refresh_token: string; refresh_expires_at: string; connected_at: string };

export const SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
];

export const getApp = () => readSecret<EbayApp>('ebay-app');
export async function saveApp(app: EbayApp) {
  if (!/^[\w.-]{10,100}$/.test(app.appId) || !/^[\w-]{10,100}$/.test(app.certId) || !/^[\w.-]{5,120}$/.test(app.ruName)) throw new Error('Check the App ID, Cert ID and RuName — one of them looks wrong.');
  await writeSecret('ebay-app', app);
}

export async function connectionStatus() {
  const [app, user] = await Promise.all([getApp().catch(() => null), readSecret<EbayUser>('ebay-user').catch(() => null)]);
  return {
    appSaved: !!app,
    appId: app ? `${app.appId.slice(0, 14)}…` : null,
    connected: !!user && new Date(user.refresh_expires_at) > new Date(),
    expiresAt: user?.refresh_expires_at ?? null,
  };
}

const basic = (app: EbayApp) => 'Basic ' + Buffer.from(`${app.appId}:${app.certId}`).toString('base64');

async function tokenRequest(app: EbayApp, body: Record<string, string>) {
  const res = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: basic(app) },
    body: new URLSearchParams(body).toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error_description || `eBay sign-in failed (${res.status}).`);
  return json;
}

/** State binds the callback to this admin's browser (checked against an HttpOnly cookie). */
export function newOAuthState() { return randomBytes(24).toString('hex'); }
export async function consentUrl(state: string) {
  const app = await getApp();
  if (!app) throw new Error('Save your eBay App ID, Cert ID and RuName first.');
  return `https://auth.ebay.com/oauth2/authorize?${new URLSearchParams({ client_id: app.appId, response_type: 'code', redirect_uri: app.ruName, scope: SCOPES.join(' '), state })}`;
}
export async function exchangeCode(code: string) {
  const app = await getApp();
  if (!app) throw new Error('Save your eBay app keys first.');
  const j = await tokenRequest(app, { grant_type: 'authorization_code', code, redirect_uri: app.ruName });
  await writeSecret('ebay-user', { refresh_token: j.refresh_token, refresh_expires_at: new Date(Date.now() + j.refresh_token_expires_in * 1000).toISOString(), connected_at: new Date().toISOString() } satisfies EbayUser);
  userCache = null;
}
export async function disconnect() {
  await serverDb().from('integration_credentials').delete().eq('id', 'ebay-user');
  userCache = null;
}

let userCache: { token: string; expiry: number } | null = null;
export async function userToken() {
  if (userCache && Date.now() < userCache.expiry - 60_000) return userCache.token;
  const [app, user] = await Promise.all([getApp(), readSecret<EbayUser>('ebay-user')]);
  if (!app || !user) throw new Error('eBay is not connected. Open Channels → eBay → Connect.');
  if (new Date(user.refresh_expires_at) < new Date()) throw new Error('The eBay connection has expired. Reconnect it in Channels.');
  const j = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: user.refresh_token, scope: SCOPES.join(' ') });
  userCache = { token: j.access_token, expiry: Date.now() + j.expires_in * 1000 };
  return userCache.token;
}

let appCache: { token: string; expiry: number } | null = null;
/** Application token for public Browse searches (pricing). */
export async function appToken() {
  if (appCache && Date.now() < appCache.expiry - 60_000) return appCache.token;
  const app = await getApp();
  if (!app) throw new Error('eBay app keys not saved.');
  const j = await tokenRequest(app, { grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' });
  appCache = { token: j.access_token, expiry: Date.now() + j.expires_in * 1000 };
  return appCache.token;
}

/** Background-sync bearer check: compares against the SHA-256 stored by the migration. */
export async function validSyncToken(header: string | null) {
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const { data } = await serverDb().from('ebay_settings').select('sync_token_hash').eq('id', true).maybeSingle();
  if (!data?.sync_token_hash) return false;
  const a = Buffer.from(createHash('sha256').update(token).digest('hex')), b = Buffer.from(data.sync_token_hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
