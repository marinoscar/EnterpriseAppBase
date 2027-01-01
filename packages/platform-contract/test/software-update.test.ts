// The software-update contract (#1229): canonical JSON is deterministic, refs
// are validated, the request is strict, and the value lists agree.
import { describe, expect, it } from 'vitest';

import {
  ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES,
  SOFTWARE_UPDATE_RUN_STATUSES,
  UPDATE_CLI_ONLY_OPTIONS,
  UPDATE_FORM_OPTION_IDS,
  UPDATE_FORM_OPTIONS,
  UPDATE_STEPS,
  canonicalJson,
  checkResultSchema,
  isValidUpdateRef,
  runnerRequestEnvelopeSchema,
  runnerRequestPayloadSchema,
  runnerRunStatusSchema,
  softwareUpdateRunListQuerySchema,
  startSoftwareUpdateRequestSchema,
} from '../src/software-update/index.js';

const RUN_ID = '3f1c2a8e-5b7d-4e0a-9c11-2d6f8a9b0c3d';

const payload = {
  v: 1,
  kind: 'update',
  runId: RUN_ID,
  issuedAt: '2026-01-01T00:00:00.000Z',
  requestedBy: { userId: 'user-1', credentialKind: 'session' },
  update: { ref: 'v1.2.3', options: { force: true } },
};

describe('canonicalJson', () => {
  it('sorts keys recursively and has no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}');
  });

  it('is independent of insertion order', () => {
    expect(canonicalJson({ a: 1, b: { x: 1, y: 2 } })).toBe(canonicalJson({ b: { y: 2, x: 1 }, a: 1 }));
  });

  it('drops undefined members and keeps array order', () => {
    expect(canonicalJson({ a: undefined, b: [2, 1] })).toBe('{"b":[2,1]}');
  });
});

describe('isValidUpdateRef', () => {
  it.each(['main', 'v1.2.3', 'release/2026-01', 'a1b2c3d4', 'feature/x_y-z'])('accepts %s', (ref) => {
    expect(isValidUpdateRef(ref)).toBe(true);
  });

  it.each(['', '-f', '--upload-pack=x', 'a..b', 'x@{1}', 'branch.lock', 'a b', 'a;b', 'a$(b)', 'x'.repeat(201)])('rejects %j', (ref) => {
    expect(isValidUpdateRef(ref)).toBe(false);
  });
});

describe('request schemas', () => {
  it('parses a valid payload and envelope', () => {
    expect(runnerRequestPayloadSchema.safeParse(payload).success).toBe(true);
    expect(runnerRequestEnvelopeSchema.safeParse({ payload, sig: 'a'.repeat(64) }).success).toBe(true);
  });

  it('rejects an unknown key at every level', () => {
    expect(runnerRequestPayloadSchema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
    expect(runnerRequestPayloadSchema.safeParse({ ...payload, update: { ...payload.update, extra: 1 } }).success).toBe(false);
    expect(runnerRequestPayloadSchema.safeParse({ ...payload, requestedBy: { ...payload.requestedBy, x: 1 } }).success).toBe(false);
    expect(runnerRequestEnvelopeSchema.safeParse({ payload, sig: 'a'.repeat(64), extra: 1 }).success).toBe(false);
  });

  it.each(UPDATE_CLI_ONLY_OPTIONS)('rejects the CLI-only option %s', (option) => {
    const bad = { ...payload, update: { options: { [option]: true } } };
    expect(runnerRequestPayloadSchema.safeParse(bad).success).toBe(false);
  });

  it('requires update when kind is update, and allows check without it', () => {
    const { update: _omit, ...rest } = payload;
    expect(runnerRequestPayloadSchema.safeParse(rest).success).toBe(false);
    expect(runnerRequestPayloadSchema.safeParse({ ...rest, kind: 'check' }).success).toBe(true);
  });

  it('rejects a bad ref, a bad signature and a bad run id', () => {
    expect(runnerRequestPayloadSchema.safeParse({ ...payload, update: { ref: '--x', options: {} } }).success).toBe(false);
    expect(runnerRequestEnvelopeSchema.safeParse({ payload, sig: 'xyz' }).success).toBe(false);
    expect(runnerRequestPayloadSchema.safeParse({ ...payload, runId: 'nope' }).success).toBe(false);
  });
});

describe('startSoftwareUpdateRequestSchema', () => {
  it('requires the literal confirmation and defaults backupFirst to true', () => {
    expect(startSoftwareUpdateRequestSchema.safeParse({ confirmation: 'update' }).success).toBe(false);
    expect(startSoftwareUpdateRequestSchema.parse({ confirmation: 'UPDATE' }).backupFirst).toBe(true);
  });

  it('makes appVersion and noVersionBump mutually exclusive', () => {
    expect(startSoftwareUpdateRequestSchema.safeParse({ confirmation: 'UPDATE', appVersion: '1.2.3', noVersionBump: true }).success).toBe(false);
    expect(startSoftwareUpdateRequestSchema.safeParse({ confirmation: 'UPDATE', appVersion: '1.2.3' }).success).toBe(true);
  });

  it('is strict about options and keys', () => {
    expect(startSoftwareUpdateRequestSchema.safeParse({ confirmation: 'UPDATE', options: { rotateAppPassword: true } }).success).toBe(false);
    expect(startSoftwareUpdateRequestSchema.safeParse({ confirmation: 'UPDATE', whatever: 1 }).success).toBe(false);
  });
});

describe('status files and lists', () => {
  it('parses a status and a check result', () => {
    const status = {
      v: 1, runId: RUN_ID, kind: 'update', state: 'running', startedAt: '2026-01-01T00:00:00.000Z', heartbeatAt: '2026-01-01T00:00:05.000Z',
      cliName: 'appctl', cliVersion: '1.0.0', steps: [{ id: 'build', title: 'Build images', state: 'running' }], eventSeq: 3,
    };
    expect(runnerRunStatusSchema.safeParse(status).success).toBe(true);
    expect(checkResultSchema.safeParse({ v: 1, runId: RUN_ID, checkedAt: '2026-01-01T00:00:00.000Z', ok: true, deployed: {} }).success).toBe(true);
  });

  it('lists every form option once, all default off, and the ids match', () => {
    expect(UPDATE_FORM_OPTIONS.map((o) => o.option)).toEqual([...UPDATE_FORM_OPTION_IDS]);
    expect(UPDATE_FORM_OPTIONS.every((o) => o.default === false)).toBe(true);
    expect(new Set(UPDATE_FORM_OPTIONS.map((o) => o.flag)).size).toBe(UPDATE_FORM_OPTIONS.length);
    expect(UPDATE_FORM_OPTION_IDS.filter((id) => (UPDATE_CLI_ONLY_OPTIONS as readonly string[]).includes(id))).toEqual([]);
  });

  it('has unique step ids and active statuses inside the status list', () => {
    expect(new Set(UPDATE_STEPS.map((s) => s.id)).size).toBe(UPDATE_STEPS.length);
    for (const s of ACTIVE_SOFTWARE_UPDATE_RUN_STATUSES) expect(SOFTWARE_UPDATE_RUN_STATUSES).toContain(s);
  });

  it('bounds the list query', () => {
    expect(softwareUpdateRunListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(softwareUpdateRunListQuerySchema.safeParse({ pageSize: 101 }).success).toBe(false);
  });
});

describe('a check of a chosen ref, and what it answers (#1260)', () => {
  const check = { v: 1, runId: RUN_ID, checkedAt: '2026-01-01T00:00:00.000Z', ok: true, deployed: {} };

  it('a check request carries a safe ref only', () => {
    const request = { ...payload, kind: 'check', update: undefined };
    expect(runnerRequestPayloadSchema.safeParse({ ...request, check: { ref: 'release/9.0' } }).success).toBe(true);
    expect(runnerRequestPayloadSchema.safeParse({ ...request, check: { ref: '--x' } }).success).toBe(false);
    expect(runnerRequestPayloadSchema.safeParse({ ...request, check: { other: 1 } }).success).toBe(false);
  });

  it('a check result keeps the floor and the remote version', () => {
    const parsed = checkResultSchema.parse({
      ...check,
      versionFloor: '1.5.1',
      remote: { ref: 'main', sha: 'abc', commitsBehind: 1, latestTags: [], version: '1.5.1' },
    });
    expect(parsed.versionFloor).toBe('1.5.1');
    expect(parsed.remote?.version).toBe('1.5.1');
  });
});
