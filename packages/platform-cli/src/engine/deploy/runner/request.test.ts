import { describe, expect, it } from 'vitest';

import { RUNNER_REQUEST_MAX_AGE_MS } from '@marinoscar/platform-contract/software-update';

import { TEST_SECRET, envelopeOf, payloadOf } from '../testing/runner-fixtures.js';

import { classifyRequest } from './request.js';
import { signPayload, verifySignature } from './signing.js';

const now = new Date('2026-01-01T12:00:00.000Z');
const base = { secret: TEST_SECRET, now, runExists: () => false };
const fresh = (overrides = {}): ReturnType<typeof payloadOf> => payloadOf({ issuedAt: now.toISOString(), ...overrides });

describe('signing', () => {
  it('is stable across key order and verifies', () => {
    const payload = fresh();
    const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(payload).reverse())));
    expect(signPayload(reordered, TEST_SECRET)).toBe(signPayload(payload, TEST_SECRET));
    expect(verifySignature(payload, signPayload(payload, TEST_SECRET), TEST_SECRET)).toBe(true);
  });

  it('rejects a short or non-hex signature and an empty secret without throwing', () => {
    const payload = fresh();
    expect(verifySignature(payload, 'abcd', TEST_SECRET)).toBe(false);
    expect(verifySignature(payload, 'zz'.repeat(32), TEST_SECRET)).toBe(false);
    expect(verifySignature(payload, signPayload(payload, ''), '')).toBe(false);
  });
});

describe('classifyRequest', () => {
  it('accepts a good request', () => {
    const verdict = classifyRequest(JSON.stringify(envelopeOf(fresh())), base);
    expect(verdict.ok).toBe(true);
  });

  it('rejects a tampered payload as INVALID_SIGNATURE, without a run id', () => {
    const envelope = envelopeOf(fresh());
    envelope.payload.update = { ref: 'evil', options: {} };
    const verdict = classifyRequest(JSON.stringify(envelope), base);
    expect(verdict).toMatchObject({ ok: false, code: 'INVALID_SIGNATURE' });
    expect((verdict as { runId?: string }).runId).toBeUndefined();
  });

  it('rejects the wrong secret', () => {
    const verdict = classifyRequest(JSON.stringify(envelopeOf(fresh(), 'b'.repeat(64))), base);
    expect(verdict).toMatchObject({ ok: false, code: 'INVALID_SIGNATURE' });
  });

  it('rejects an unknown key (strict schema) even when it is signed', () => {
    const payload = { ...fresh(), extra: 1 } as never;
    const verdict = classifyRequest(JSON.stringify({ payload, sig: signPayload(payload, TEST_SECRET) }), base);
    expect(verdict).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
  });

  it('rejects a disallowed option such as rotateAppPassword even when signed', () => {
    const payload = fresh({ update: { options: { rotateAppPassword: true } } as never });
    const verdict = classifyRequest(JSON.stringify({ payload, sig: signPayload(payload, TEST_SECRET) }), base);
    expect(verdict).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
  });

  it('rejects an option ref that looks like a git flag', () => {
    const payload = fresh({ update: { ref: '--upload-pack=x', options: {} } });
    const verdict = classifyRequest(JSON.stringify({ payload, sig: signPayload(payload, TEST_SECRET) }), base);
    expect(verdict).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
  });

  it('rejects malformed JSON and oversize files', () => {
    expect(classifyRequest('{nope', base)).toMatchObject({ code: 'INVALID_REQUEST' });
    expect(classifyRequest(' '.repeat(70_000), base)).toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('rejects an expired request, naming its run id (the signature held)', () => {
    const old = fresh({ issuedAt: new Date(now.getTime() - RUNNER_REQUEST_MAX_AGE_MS - 1000).toISOString() });
    const verdict = classifyRequest(JSON.stringify(envelopeOf(old)), base);
    expect(verdict).toMatchObject({ ok: false, code: 'EXPIRED', runId: old.runId });
  });

  it('accepts a request at the edge of the window', () => {
    const edge = fresh({ issuedAt: new Date(now.getTime() - RUNNER_REQUEST_MAX_AGE_MS + 1000).toISOString() });
    expect(classifyRequest(JSON.stringify(envelopeOf(edge)), base).ok).toBe(true);
  });

  it('rejects a replay', () => {
    const payload = fresh();
    const verdict = classifyRequest(JSON.stringify(envelopeOf(payload)), { ...base, runExists: (id) => id === payload.runId });
    expect(verdict).toMatchObject({ ok: false, code: 'REPLAY' });
  });

  it('rejects everything when the secret is missing or empty', () => {
    const raw = JSON.stringify(envelopeOf(fresh()));
    expect(classifyRequest(raw, { ...base, secret: undefined })).toMatchObject({ code: 'NO_SECRET' });
    expect(classifyRequest(raw, { ...base, secret: '' })).toMatchObject({ code: 'NO_SECRET' });
  });

  it('requires update for an update request and allows a bare check', () => {
    const noUpdate = fresh();
    delete noUpdate.update;
    expect(classifyRequest(JSON.stringify({ payload: noUpdate, sig: signPayload(noUpdate, TEST_SECRET) }), base)).toMatchObject({ code: 'INVALID_REQUEST' });
    const check = fresh({ kind: 'check' });
    delete check.update;
    expect(classifyRequest(JSON.stringify(envelopeOf(check)), base).ok).toBe(true);
  });
});
