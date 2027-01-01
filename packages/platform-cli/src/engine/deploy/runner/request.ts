import {
  RUNNER_REQUEST_MAX_AGE_MS,
  runnerRequestEnvelopeSchema,
  type RunnerRequestEnvelope,
} from '@marinoscar/platform-contract/software-update';

import { verifySignature } from './signing.js';

/** Largest request file the runner reads. A real one is well under 2 KiB. */
export const REQUEST_MAX_BYTES = 64 * 1024;

/** Why a request was refused. */
export type RejectCode = 'INVALID_SIGNATURE' | 'INVALID_REQUEST' | 'EXPIRED' | 'REPLAY' | 'NO_SECRET';

/**
 * The verdict on one request file.
 *
 * `runId` is present only when the signature verified: an unsigned file must
 * never be able to claim (and so burn) a real run's folder.
 *
 * @stability experimental
 */
export type RequestVerdict =
  | { ok: true; envelope: RunnerRequestEnvelope }
  | { ok: false; code: RejectCode; message: string; runId?: string; kind?: 'update' | 'check' };

/** What {@link classifyRequest} needs besides the file text. */
export interface ClassifyOptions {
  /** `UPDATE_RUNNER_SECRET`, or undefined when the `.env` has none. */
  secret: string | undefined;
  /** The current time. */
  now: Date;
  /** Whether `runs/<runId>` already exists. */
  runExists: (runId: string) => boolean;
}

/**
 * Judges one request: secret present, strict schema, signature, age, replay.
 *
 * @stability experimental
 */
export function classifyRequest(raw: string, options: ClassifyOptions): RequestVerdict {
  if (options.secret === undefined || options.secret.length === 0) {
    return { ok: false, code: 'NO_SECRET', message: 'UPDATE_RUNNER_SECRET is not set in the deployment .env' };
  }
  if (raw.length > REQUEST_MAX_BYTES) {
    return { ok: false, code: 'INVALID_REQUEST', message: 'The request file is too large' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'INVALID_REQUEST', message: 'The request is not valid JSON' };
  }
  const envelope = runnerRequestEnvelopeSchema.safeParse(parsed);
  if (!envelope.success) {
    return { ok: false, code: 'INVALID_REQUEST', message: 'The request does not match the contract' };
  }
  const { payload, sig } = envelope.data;
  if (!verifySignature(payload, sig, options.secret)) {
    return { ok: false, code: 'INVALID_SIGNATURE', message: 'The signature does not verify' };
  }
  const issued = Date.parse(payload.issuedAt);
  const age = options.now.getTime() - issued;
  if (age > RUNNER_REQUEST_MAX_AGE_MS || age < -RUNNER_REQUEST_MAX_AGE_MS) {
    return { ok: false, code: 'EXPIRED', message: 'The request is outside its validity window', runId: payload.runId, kind: payload.kind };
  }
  if (options.runExists(payload.runId)) {
    return { ok: false, code: 'REPLAY', message: 'This run id was already used' };
  }
  return { ok: true, envelope: envelope.data };
}
