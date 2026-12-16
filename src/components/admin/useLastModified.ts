// src/components/admin/useLastModified.ts
// "Last modified by" for a plate or die, as the text to show.

import { useQuery } from '@tanstack/react-query';
import { lastModifiedLabel, type LastChange } from '@/lib/plateDie';

export function useLastModified(kind: 'plates' | 'dies', record: { id: string; created_at: string; updated_at: string }): string {
  const { data, isLoading, isError } = useQuery<LastChange | null>({
    // updated_at moves with every edit, so an answer never goes stale.
    queryKey: ['last-modified', kind, record.id, record.updated_at],
    queryFn: async () => {
      const res = await fetch(`/api/${kind}/${record.id}`);
      if (!res.ok) throw new Error('Failed to load who changed this');
      return (await res.json()).modified;
    },
    staleTime: Infinity,
  });
  return isLoading ? 'Loading…' : isError ? 'Couldn’t load' : lastModifiedLabel(record, data);
}
