import { createHmac, timingSafeEqual } from 'node:crypto';

import { canonicalJson, type RunnerRequestPayload } from '@marinoscar/platform-contract/software-update';

/**
 * HMAC-SHA256 over `canonicalJson(payload)`, as 64 hex characters: what the
 * API signs and the runner verifies.
 *
 * @stability experimental
 */
export function signPayload(payload: RunnerRequestPayload, secret: string): string {
  return createHmac('sha256', secret).update(canonicalJson(payload)).digest('hex');
}

/**
 * Whether `sig` is the signature of `payload` under `secret`, compared in
 * constant time.
 *
 * @stability experimental
 */
export function verifySignature(payload: RunnerRequestPayload, sig: string, secret: string): boolean {
  if (secret.length === 0) return false;
  const expected = Buffer.from(signPayload(payload, secret), 'hex');
  const given = Buffer.from(sig, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
