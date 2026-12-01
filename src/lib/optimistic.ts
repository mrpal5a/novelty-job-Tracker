// src/lib/optimistic.ts
//
// Optimistic writes for lists held in React Query: the screen changes the
// moment someone taps, the request goes out behind it, and if the server says
// no (or the connection drops) every cached copy is put back exactly as it was
// and the server's reason is shown. Either way the list is re-read afterwards,
// so what stays on screen is always what the database holds.
//
// Only for writes the server almost always accepts (a status pick, a delete).
// Stage changes, dispatch quantities and stock issues stay wait-for-the-server
// on purpose: the server refuses those often enough (prerequisites, "not your
// stage", someone else saved first) that a row jumping and snapping back would
// be worse than the short wait — see useJobActions.

import toast from 'react-hot-toast';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

type Options = {
  queryClient: QueryClient;
  /** Prefix: every cached query under it changes (all pages, all filters). */
  queryKey: QueryKey;
  /**
   * Gets each cached value under the prefix. Return it unchanged when it is
   * not the shape you are changing — a summary can share the prefix.
   */
  update: (data: unknown) => unknown;
  send: () => Promise<Response>;
  /** Shown when the server refuses without a message of its own. */
  failMsg: string;
};

/** Resolves to the server's JSON on success, or null after undoing the change. */
export async function optimisticWrite<T = Record<string, unknown>>(
  { queryClient, queryKey, update, send, failMsg }: Options,
): Promise<T | null> {
  // A poll landing mid-request would paint the old row back over the new one.
  await queryClient.cancelQueries({ queryKey });
  const before = queryClient.getQueriesData({ queryKey });
  queryClient.setQueriesData({ queryKey }, (d: unknown) => (d === undefined ? d : update(d)));
  const undo = () => before.forEach(([key, data]) => queryClient.setQueryData(key, data));

  try {
    const res  = await send();
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      undo();
      toast.error(body.error ?? failMsg);
      return null;
    }
    return body as T;
  } catch {
    undo();
    toast.error('No connection: change undone. Try again.');
    return null;
  } finally {
    queryClient.invalidateQueries({ queryKey });
  }
}
