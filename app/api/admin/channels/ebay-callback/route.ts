import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { isAdmin } from '@/lib/admin';
import { exchangeCode } from '@/lib/channels/ebay-auth';
export const dynamic = 'force-dynamic';

// eBay sends the seller here after they click Agree (set as the RuName's "auth accepted URL").
export async function GET(req: NextRequest) {
  const back = (q: string) => NextResponse.redirect(new URL(`/admin/channels?tab=ebay&${q}`, req.url));
  if (!await isAdmin()) return NextResponse.redirect(new URL('/sign-in', req.url));
  const code = req.nextUrl.searchParams.get('code');
  const state = req.nextUrl.searchParams.get('state') || '';
  const expected = req.cookies.get('ebay_oauth_state')?.value || '';
  const ok = state.length === expected.length && state.length > 0 && timingSafeEqual(Buffer.from(state), Buffer.from(expected));
  if (!code) return back('ebay=declined');
  if (!ok) return back('ebay=expired');
  try { await exchangeCode(code); } catch { return back('ebay=failed'); }
  const res = back('ebay=connected');
  res.cookies.delete('ebay_oauth_state');
  return res;
}
