'use client';
// src/components/admin/ExportButton.tsx
// One-click download of all the app's data: the linked Excel file the team can
// work from while the app is down, or a ZIP of plain CSVs.

import { useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import toast from 'react-hot-toast';
import { LoadingButton } from '@/components/ui/Loading';

const FORMATS = {
  xlsx: { label: 'Export to Excel', icon: FileSpreadsheet, title: 'One linked Excel file to keep working from if the app is down' },
  zip:  { label: 'Export as CSV (zip)', icon: Download, title: 'Every list as its own CSV file' },
} as const;

/** A row in the header's account menu. */
export default function ExportButton({ format }: { format: keyof typeof FORMATS }) {
  const { label, icon: Icon, title } = FORMATS[format];
  const [busy, setBusy] = useState(false);

  async function handleExport() {
    if (busy) return;
    setBusy(true);

    try {
      const res = await fetch(`/api/export?format=${format}`);

      if (!res.ok) {
        // The route answers with JSON on failure and the file on success.
        const data = await res.json().catch(() => null);
        toast.error(data?.error ?? 'Export failed. Please try again.');
        return;
      }

      const blob = await res.blob();
      const name = res.headers.get('X-Export-Filename') ?? `export.${format}`;

      // Anchor + object URL — the only way to name a file that arrived
      // over fetch() rather than a direct navigation.
      const url  = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);

      toast.success('Export downloaded');
    } catch {
      toast.error('Network error. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <LoadingButton
      onClick={handleExport}
      loading={busy}
      loadingStages={['Collecting records…', 'Linking pages…', 'Packing file…']}
      title={title}
      className="flex min-h-11 w-full items-center justify-start gap-2.5 rounded-lg px-3 text-sm font-medium text-brand-ink transition-colors hover:bg-brand-surface-hover disabled:opacity-70"
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {label}
    </LoadingButton>
  );
}
