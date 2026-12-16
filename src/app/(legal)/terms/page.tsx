// src/app/(legal)/terms/page.tsx
import type { Metadata } from 'next';
import { getBranding } from '@/lib/branding';

export const metadata: Metadata = { title: 'Terms of Use' };

export default async function TermsPage() {
  const { name } = await getBranding();
  return (
    <>
      <h1>Terms of Use</h1>
      <p className="text-sm text-brand-muted">Last updated 16 December 2026</p>
      <p>These terms cover the use of this site, run by {name}.</p>

      <h2>Order tracking</h2>
      <p>Customers can use the tracking page to check their own orders. Please look up only orders that belong to your company.</p>

      <h2>Staff accounts</h2>
      <p>The admin area is for authorised staff. Keep your sign-in details private and tell us if you think someone else has used them.</p>

      <h2>Order information</h2>
      <p>We try to keep statuses and dates correct and up to date, but they can change during production. The tracking page does not replace your purchase order or any written agreement with us.</p>

      <h2>Fair use</h2>
      <p>Do not try to break into the site, overload it, or collect other companies&apos; information from it.</p>

      <h2>Availability</h2>
      <p>The site may sometimes be unavailable for maintenance or for reasons outside our control.</p>
    </>
  );
}
