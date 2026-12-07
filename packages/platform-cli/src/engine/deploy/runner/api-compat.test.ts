import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SoftwareUpdatePrepareHandler,
  SoftwareUpdateRunStore,
  SoftwareUpdateSpool,
  resolveSoftwareUpdateModuleOptions,
  spoolLayout,
  writeRequestFile,
  signEnvelope,
} from '@marinoscar/platform-api/software-update';

import { classifyRequest } from './request.js';

// =============================================================================
// What the API writes into the spool is what this runner accepts
// =============================================================================
//
// The API (`@marinoscar/platform-api/software-update`, built) and this runner
// ship as two packages and meet only through a signed file. This is the one
// test that imports both: the API's real prepare job writes a request, the
// runner's real `classifyRequest` judges it. A change to the payload, the
// canonical JSON, the signature or the file layout on either side fails here.
// =============================================================================

const SECRET = 's'.repeat(40);
const USER = '00000000-0000-4000-8000-0000000000aa';
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Row {
  id: string;
  status: string;
  [key: string]: unknown;
}

/** Just the two `softwareUpdateRun` calls the prepare job makes for a run with no backup. */
function fakePrisma(rows: Row[]) {
  return {
    softwareUpdateRun: {
      findUnique: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null,
      updateMany: async ({ where, data }: { where: { id: string; status: { in: string[] } }; data: Record<string, unknown> }) => {
        const hit = rows.filter((r) => r.id === where.id && where.status.in.includes(r.status));
        for (const row of hit) Object.assign(row, data);
        return { count: hit.length };
      },
    },
  };
}

async function prepare(credentialKind: 'session' | 'pat' | 'oauth', extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'compat-spool-'));
  dirs.push(dir);
  const layout = spoolLayout(dir);
  mkdirSync(layout.requests, { recursive: true });
  mkdirSync(layout.runs, { recursive: true });
  const runId = '11111111-1111-4111-8111-111111111111';
  const row: Row = {
    id: runId,
    status: 'queued',
    phase: null,
    requestedById: USER,
    credentialKind,
    ref: null,
    appVersion: null,
    noVersionBump: false,
    options: {},
    backupFirst: false,
    ...extra,
  };
  const store = new SoftwareUpdateRunStore(fakePrisma([row]) as never, { notify: vi.fn() } as never);
  const spool = new SoftwareUpdateSpool(
    resolveSoftwareUpdateModuleOptions({ spoolDir: dir, runnerSecret: () => SECRET, cliName: 'appctl' }),
  );
  const handler = new SoftwareUpdatePrepareHandler({ register: vi.fn() } as never, store, spool, undefined as never);
  await handler.process({ id: 'job-1', type: 'software_update.prepare', subjectId: runId, payload: { runId } } as never);
  expect(row.status).toBe('handed_off');
  return { raw: readFileSync(layout.requests + `/${runId}.json`, 'utf8'), runId };
}

const fresh = { runExists: () => false };

describe('the API against the runner (request files)', () => {
  it.each(['session', 'pat', 'oauth'] as const)('accepts the update request the prepare job writes for a %s credential', async (kind) => {
    const { raw, runId } = await prepare(kind, { ref: 'v2.0.0', noVersionBump: true, options: { force: true } });
    const verdict = classifyRequest(raw, { secret: SECRET, now: new Date(), ...fresh });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.envelope.payload).toMatchObject({
      kind: 'update',
      runId,
      requestedBy: { userId: USER, credentialKind: kind },
      update: { ref: 'v2.0.0', noVersionBump: true, options: { force: true } },
    });
  });

  it('accepts an update request with no ref, version or options', async () => {
    const { raw } = await prepare('session');
    expect(classifyRequest(raw, { secret: SECRET, now: new Date(), ...fresh }).ok).toBe(true);
  });

  it('accepts a check request signed and written by the API primitives', () => {
    const dir = mkdtempSync(join(tmpdir(), 'compat-spool-'));
    dirs.push(dir);
    const layout = spoolLayout(dir);
    mkdirSync(layout.requests, { recursive: true });
    const runId = '22222222-2222-4222-8222-222222222222';
    writeRequestFile(
      layout,
      runId,
      signEnvelope({ v: 1, kind: 'check', runId, issuedAt: new Date().toISOString(), requestedBy: { userId: USER, credentialKind: 'pat' } }, SECRET),
    );
    const verdict = classifyRequest(readFileSync(layout.requests + `/${runId}.json`, 'utf8'), { secret: SECRET, now: new Date(), ...fresh });
    expect(verdict.ok).toBe(true);
  });

  it('refuses the same file under another secret, once tampered with, once expired and once replayed', async () => {
    const { raw, runId } = await prepare('pat', { ref: 'main' });
    const now = new Date();
    expect(classifyRequest(raw, { secret: 'x'.repeat(40), now, ...fresh })).toMatchObject({ ok: false, code: 'INVALID_SIGNATURE' });
    expect(classifyRequest(raw, { secret: undefined, now, ...fresh })).toMatchObject({ ok: false, code: 'NO_SECRET' });

    const tampered = JSON.parse(raw) as { payload: { update: { ref: string } } };
    tampered.payload.update.ref = 'attacker-branch';
    expect(classifyRequest(JSON.stringify(tampered), { secret: SECRET, now, ...fresh })).toMatchObject({ ok: false, code: 'INVALID_SIGNATURE' });

    const later = new Date(now.getTime() + 24 * 60 * 60_000);
    expect(classifyRequest(raw, { secret: SECRET, now: later, ...fresh })).toMatchObject({ ok: false, code: 'EXPIRED', runId });
    expect(classifyRequest(raw, { secret: SECRET, now, runExists: (id) => id === runId })).toMatchObject({ ok: false, code: 'REPLAY' });
  });
});
