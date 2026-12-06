import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RunnerRequestEnvelope, RunnerRequestPayload } from '@marinoscar/platform-contract/software-update';

import { composeCwd } from '../compose-command.js';
import { signPayload } from '../runner/signing.js';
import { atomicWrite, ensureSpool, spoolPaths, type SpoolPaths } from '../runner/spool.js';

/** The signing secret every runner test uses. */
export const TEST_SECRET = 'a'.repeat(64);

/** A throwaway deployment with an `.env` holding {@link TEST_SECRET} and an ensured spool. */
export function makeDeployment(env: Record<string, string> = { UPDATE_RUNNER_SECRET: TEST_SECRET }): {
  deployRoot: string;
  paths: SpoolPaths;
} {
  const deployRoot = mkdtempSync(join(tmpdir(), 'runner-test-'));
  const compose = composeCwd(deployRoot);
  mkdirSync(compose, { recursive: true });
  writeFileSync(join(compose, '.env'), Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  const paths = spoolPaths(deployRoot);
  ensureSpool(paths);
  return { deployRoot, paths };
}

/** A valid update payload, with overrides. */
export function payloadOf(overrides: Partial<RunnerRequestPayload> = {}): RunnerRequestPayload {
  return {
    v: 1,
    kind: 'update',
    runId: randomUUID(),
    issuedAt: new Date().toISOString(),
    requestedBy: { userId: 'user-1', credentialKind: 'session' },
    update: { options: {} },
    ...overrides,
  };
}

/** Signs a payload into an envelope. */
export function envelopeOf(payload: RunnerRequestPayload, secret = TEST_SECRET): RunnerRequestEnvelope {
  return { payload, sig: signPayload(payload, secret) };
}

/** Writes an envelope to `requests/<runId>.json`; returns its path. */
export function dropRequest(paths: SpoolPaths, envelope: RunnerRequestEnvelope | string, name?: string): string {
  const file = join(paths.requests, name ?? (typeof envelope === 'string' ? `${randomUUID()}.json` : `${envelope.payload.runId}.json`));
  atomicWrite(file, typeof envelope === 'string' ? envelope : JSON.stringify(envelope));
  return file;
}
