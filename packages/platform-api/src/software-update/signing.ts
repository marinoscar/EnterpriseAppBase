// =============================================================================
// Signing the runner request (epic #1228, story #1232)
// =============================================================================
//
// HMAC-SHA256 over `canonicalJson(payload)`, hex. Byte-compatible with the
// runner's `engine/deploy/runner/signing.ts`, which verifies it with
// `timingSafeEqual`. `canonicalJson` comes from the contract so both sides
// serialize identically; the contract itself stays crypto-free for the web.
// =============================================================================

import { createHmac, timingSafeEqual } from 'node:crypto';

import {
  canonicalJson,
  type RunnerRequestEnvelope,
  type RunnerRequestPayload,
} from '@marinoscar/platform-contract/software-update';

/**
 * The signature of a payload.
 *
 * @param payload - the request payload.
 * @param secret - `UPDATE_RUNNER_SECRET`.
 * @returns 64 lower-case hex characters.
 *
 * @stability experimental
 */
export function signPayload(payload: RunnerRequestPayload, secret: string): string {
  return createHmac('sha256', secret).update(canonicalJson(payload)).digest('hex');
}

/**
 * Whether `sig` is the payload's signature under `secret` (constant-time).
 *
 * @param payload - the request payload.
 * @param sig - the claimed signature, hex.
 * @param secret - `UPDATE_RUNNER_SECRET`.
 *
 * @stability experimental
 */
export function verifyPayloadSignature(payload: RunnerRequestPayload, sig: string, secret: string): boolean {
  if (secret.length === 0) return false;
  const expected = Buffer.from(signPayload(payload, secret), 'hex');
  const given = Buffer.from(sig, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Wraps a payload with its signature, ready to be written as a request file.
 *
 * @param payload - the request payload.
 * @param secret - `UPDATE_RUNNER_SECRET`.
 *
 * @stability experimental
 */
export function signEnvelope(payload: RunnerRequestPayload, secret: string): RunnerRequestEnvelope {
  return { payload, sig: signPayload(payload, secret) };
}
