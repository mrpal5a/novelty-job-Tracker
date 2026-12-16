// src/app/(legal)/privacy/page.tsx
import type { Metadata } from 'next';
import { getBranding } from '@/lib/branding';

export const metadata: Metadata = { title: 'Privacy Policy' };

export default async function PrivacyPage() {
  const { name } = await getBranding();
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="text-sm text-brand-muted">Last updated 16 December 2026</p>
      <p>{name} uses this site to run its label printing work and to let customers check their orders. This page says what information the site holds and why.</p>

      <h2>What we hold</h2>
      <ul>
        <li>Customer and order details: company names, contact names, email addresses, phone numbers, purchase orders, artwork, production and dispatch records.</li>
        <li>Staff accounts: name, email address, department, and a record of changes made in the system.</li>
        <li>Basic technical information, such as page speed and sign-in security checks.</li>
      </ul>

      <h2>How we use it</h2>
      <p>To produce and deliver orders, show customers their order status, send order updates, and keep the system secure and backed up. The site has no advertising, and we do not sell this information.</p>

      <h2>Cookies</h2>
      <p>Cookies keep staff signed in.</p>

      <h2>Google Drive</h2>
      <p>The system saves backup copies of our own business records to our own Google Drive. It can open only the files and folders it created there, and uses that access only to store backups. It does not access the Google accounts or files of customers or visitors.</p>

      <h2>Who else handles it</h2>
      <p>Service providers that host the site, store its data, send its messages and protect its sign-in page handle this information for us. Only authorised staff can open the admin area.</p>

      <h2>Your choices</h2>
      <p>You can ask us what we hold about you, or ask us to correct or remove it. We may need to keep some order records for business or legal reasons.</p>
    </>
  );
}
