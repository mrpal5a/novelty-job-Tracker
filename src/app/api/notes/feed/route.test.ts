// GET /api/notes/feed — read state and read receipts come from one read of
// note_reads, made with the caller's own token (migration 119).

import { describe, it, expect } from 'vitest';
import { signIn, respond, json, queries } from '@/test/api';
import { GET } from './route';

const note = (id: string, by: string) => ({
  id, job_id: null, stage: null, comment: `note ${id}`, created_by: by, created_by_email: `${by}@test.local`,
  created_at: '2026-12-11T05:00:00Z', reply_to_id: null, jobs: null,
});

describe('GET /api/notes/feed', () => {
  it('one note_reads read gives both "read by me" and who else has seen it', async () => {
    signIn('QC');
    respond((c) => {
      if (c.table === 'stage_comments') return { data: [note('n1', 'admin'), note('n2', 'admin'), note('n3', 'qc')] };
      if (c.table === 'note_reads') return { data: [
        { note_id: 'n1', user_email: 'qc@test.local',       read_at: '2026-12-11T06:00:00Z' },
        { note_id: 'n1', user_email: 'dispatch@test.local', read_at: '2026-12-11T06:01:00Z' },
        { note_id: 'n2', user_email: 'dispatch@test.local', read_at: '2026-12-11T06:02:00Z' },
        { note_id: 'n3', user_email: 'admin@test.local',    read_at: '2026-12-11T06:03:00Z' },
      ] };
    });

    const res = await GET(json('/api/notes/feed?limit=50', 'GET'));
    expect(res.status).toBe(200);
    const body = await res.json();
    const byId = Object.fromEntries(body.notes.map((n: { id: string }) => [n.id, n]));

    expect(queries('note_reads')).toHaveLength(1);
    expect(byId.n1.read).toBe(true);
    expect(byId.n2.read).toBe(false);
    expect(byId.n1.seen_by.map((s: { email: string }) => s.email)).toEqual(['qc@test.local', 'dispatch@test.local']);
    expect(byId.n3.seen_by.map((s: { email: string }) => s.email)).toEqual(['admin@test.local']);
    expect(body.unread).toBe(1); // n2 (n3 is the caller's own)
  });
});
