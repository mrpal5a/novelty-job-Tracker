// src/app/(legal)/layout.tsx
// Plain reading page for /privacy and /terms: public, linked from Google's sign-in screen.
import Link from 'next/link';
import { getBranding } from '@/lib/branding';

export default async function LegalLayout({ children }: { children: React.ReactNode }) {
  const { name, supportEmail } = await getBranding();
  const link = 'inline-flex min-h-[44px] items-center text-brand-primary underline';
  return (
    <div className="min-h-screen bg-brand-bg px-4 py-10 text-brand-ink">
      <main className="mx-auto max-w-2xl space-y-4 rounded-2xl border border-brand-border bg-brand-surface p-6 leading-relaxed sm:p-10 [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:pt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:mt-1 [&_ul]:list-disc [&_ul]:pl-5">
        <p className="text-sm text-brand-muted">{name}</p>
        {children}
        <h2>Contact</h2>
        <p>Questions? Write to <a href={`mailto:${supportEmail}`} className="text-brand-primary underline">{supportEmail}</a>.</p>
      </main>
      <nav aria-label="Legal" className="mx-auto mt-4 flex max-w-2xl gap-6 text-sm">
        <Link href="/track" className={link}>Track an order</Link>
        <Link href="/privacy" className={link}>Privacy</Link>
        <Link href="/terms" className={link}>Terms</Link>
      </nav>
    </div>
  );
}
