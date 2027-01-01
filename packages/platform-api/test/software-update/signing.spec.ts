import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  canonicalJson,
  runnerRequestEnvelopeSchema,
  type RunnerRequestPayload,
} from '@marinoscar/platform-contract/software-update';

import { signEnvelope, signPayload, verifyPayloadSignature } from '../../src/software-update/signing';
import { spoolLayout, writeCancelFile, writeRequestFile } from '../../src/software-update/spool';
import { harness, SECRET } from './support';

const payload: RunnerRequestPayload = {
  v: 1,
  kind: 'update',
  runId: '11111111-1111-4111-8111-111111111111',
  issuedAt: '2026-12-06T10:00:00.000Z',
  requestedBy: { userId: 'user-1', credentialKind: 'pat' },
  update: { ref: 'main', noVersionBump: true, options: { force: true, noCache: false } },
};

/** The runner's verification, reimplemented from `engine/deploy/runner/signing.ts`: HMAC-SHA256 hex over canonicalJson(payload). */
function runnerSignature(p: unknown, secret: string): string {
  return createHmac('sha256', secret).update(canonicalJson(p)).digest('hex');
}

describe('request signing, compatible with the host runner', () => {
  it('signs the canonical JSON with HMAC-SHA256 hex', () => {
    expect(signPayload(payload, SECRET)).toBe(runnerSignature(payload, SECRET));
  });

  it('matches a pinned vector the runner produces for the same payload and secret', () => {
    // Produced by `signPayload` of packages/platform-cli/.../runner/signing.ts.
    expect(signPayload(payload, 'a'.repeat(32))).toBe('5a547f4fc98fd70aed1ecb5075804fedfd05ee456c3f6618e3ac3c94775b6afa');
  });

  it('is independent of key order', () => {
    const shuffled = { update: payload.update, v: 1, requestedBy: payload.requestedBy, runId: payload.runId, kind: 'update', issuedAt: payload.issuedAt } as RunnerRequestPayload;
    expect(signPayload(shuffled, SECRET)).toBe(signPayload(payload, SECRET));
  });

  it('verifies, and refuses a tampered payload, a wrong secret and an empty secret', () => {
    const sig = signPayload(payload, SECRET);
    expect(verifyPayloadSignature(payload, sig, SECRET)).toBe(true);
    expect(verifyPayloadSignature({ ...payload, kind: 'check' }, sig, SECRET)).toBe(false);
    expect(verifyPayloadSignature(payload, sig, 'x'.repeat(40))).toBe(false);
    expect(verifyPayloadSignature(payload, signPayload(payload, ''), '')).toBe(false);
  });

  it('produces an envelope the runner\'s strict schema accepts', () => {
    const envelope = signEnvelope(payload, SECRET);
    expect(runnerRequestEnvelopeSchema.safeParse(JSON.parse(JSON.stringify(envelope))).success).toBe(true);
    expect(envelope.sig).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('the request file', () => {
  it('is written atomically: no temp file is left, and the final name ends in .json', () => {
    const h = harness();
    const layout = spoolLayout(h.dir);
    writeRequestFile(layout, payload.runId, signEnvelope(payload, SECRET));
    expect(readdirSync(layout.requests)).toEqual([`${payload.runId}.json`]);
    const parsed = runnerRequestEnvelopeSchema.parse(JSON.parse(readFileSync(join(layout.requests, `${payload.runId}.json`), 'utf8')));
    expect(runnerSignature(parsed.payload, SECRET)).toBe(parsed.sig);
  });

  it('writes the empty cancel marker next to it', () => {
    const h = harness();
    const layout = spoolLayout(h.dir);
    writeCancelFile(layout, payload.runId);
    expect(existsSync(join(layout.requests, `${payload.runId}.cancel`))).toBe(true);
    expect(readFileSync(join(layout.requests, `${payload.runId}.cancel`), 'utf8')).toBe('');
  });
});
