import { NextRequest, NextResponse } from 'next/server';
import { validSyncToken } from '@/lib/channels/ebay-auth';
import { runEbaySync } from '@/lib/channels/sync-runner';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Called every 15 minutes by Supabase (pg_cron + pg_net) with a Vault-held bearer token.
export async function GET(req: NextRequest) {
  if (!await validSyncToken(req.headers.get('authorization'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await runEbaySync('schedule'), { headers: { 'Cache-Control': 'no-store' } });
}
