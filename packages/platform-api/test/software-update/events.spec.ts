import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { EVENTS_PAGE_MAX } from '@marinoscar/platform-contract/software-update';

import { readEvents, spoolLayout } from '../../src/software-update/spool';
import { harness, makeRow, runnerStatus, writeStatus } from './support';

function event(seq: number): string {
  return JSON.stringify({ seq, ts: '2026-12-06T10:00:00.000Z', type: 'log', message: `line ${seq}` });
}

function writeEvents(dir: string, runId: string, lines: string[]): void {
  mkdirSync(join(dir, 'runs', runId), { recursive: true });
  writeFileSync(join(dir, 'runs', runId, 'events.jsonl'), `${lines.join('\n')}\n`);
}

describe('events cursor', () => {
  const runId = '22222222-2222-4222-8222-222222222222';

  it('returns events after the cursor, in order, and stops at the limit', async () => {
    const h = harness();
    writeEvents(h.dir, runId, [1, 2, 3, 4, 5].map(event));
    const layout = spoolLayout(h.dir);
    expect((await readEvents(layout, runId, 0, 100)).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await readEvents(layout, runId, 2, 2)).map((e) => e.seq)).toEqual([3, 4]);
    expect(await readEvents(layout, runId, 5, 10)).toEqual([]);
  });

  it('skips malformed lines and a missing file', async () => {
    const h = harness();
    writeEvents(h.dir, runId, [event(1), '{not json', '', JSON.stringify({ seq: 'x' }), event(2)]);
    const layout = spoolLayout(h.dir);
    expect((await readEvents(layout, runId, 0, 10)).map((e) => e.seq)).toEqual([1, 2]);
    expect(await readEvents(layout, 'no-such-run', 0, 10)).toEqual([]);
  });

  it('sees lines appended later', async () => {
    const h = harness();
    writeEvents(h.dir, runId, [event(1)]);
    const layout = spoolLayout(h.dir);
    expect((await readEvents(layout, runId, 0, 10)).map((e) => e.seq)).toEqual([1]);
    appendFileSync(join(h.dir, 'runs', runId, 'events.jsonl'), `${event(2)}\n`);
    expect((await readEvents(layout, runId, 1, 10)).map((e) => e.seq)).toEqual([2]);
  });

  describe('through the service', () => {
    it('reports nextAfter and done only when the run is final and the file is exhausted', async () => {
      const h = harness();
      const row = makeRow({ status: 'running' });
      h.prisma.rows.push(row);
      writeEvents(h.dir, row.id, [1, 2, 3].map(event));

      const first = await h.service.getEvents(row.id, 0, 2);
      expect(first).toMatchObject({ nextAfter: 2, done: false });
      expect(first.events.map((e) => e.seq)).toEqual([1, 2]);

      row.status = 'succeeded';
      writeStatus(h.dir, row.id, runnerStatus(row.id, { state: 'succeeded' }));
      const second = await h.service.getEvents(row.id, 2, 2);
      expect(second).toMatchObject({ nextAfter: 3, done: true });

      // Final, but a full page: more may remain.
      const partial = await h.service.getEvents(row.id, 0, 3);
      expect(partial.done).toBe(false);
    });

    it('clamps the limit to EVENTS_PAGE_MAX and 404s an unknown run', async () => {
      const h = harness();
      const row = makeRow({ status: 'running' });
      h.prisma.rows.push(row);
      writeEvents(h.dir, row.id, Array.from({ length: EVENTS_PAGE_MAX + 20 }, (_, i) => event(i + 1)));
      expect((await h.service.getEvents(row.id, 0, 10_000)).events).toHaveLength(EVENTS_PAGE_MAX);
      await expect(h.service.getEvents('33333333-3333-4333-8333-333333333333', 0, 10)).rejects.toMatchObject({ status: 404 });
    });
  });
});
