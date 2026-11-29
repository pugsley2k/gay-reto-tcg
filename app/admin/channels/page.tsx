import Link from 'next/link';
import { redirect } from 'next/navigation';
import { isAdmin } from '@/lib/admin';
import ChannelsHub from '@/components/ChannelsHub';
import studio from '@/components/SellerStudio.module.css';
export const metadata = { title: 'Channels · Gay Retro TCG', robots: { index: false, follow: false } };
export default async function ChannelsPage() {
  if (!await isAdmin()) redirect('/sign-in');
  return <main id="main-content" className={studio.studio}><p><Link href="/admin">← Seller Studio</Link></p><ChannelsHub /></main>;
}
