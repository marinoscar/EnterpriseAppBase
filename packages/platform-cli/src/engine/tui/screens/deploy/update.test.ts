import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VERSIONED_MANIFESTS } from '../../../deploy/app-version.js';
import type { runCommand } from '../../../deploy/executor.js';
import type { DeployState } from '../../../deploy/state.js';
import type { UpdateOptions } from '../../../deploy/update.js';

// =============================================================================
// `refField`/`versionField`/`lookUpRelease`/`performUpdate`'s own logic (issues
// #648, #1260): the ref and version questions of `deploy update`.
//
// `runUpdate` is mocked so `performUpdate` is exercised as a PURE translation
// from answers to the options object it hands over -- the pipeline itself
// (build, migrate, restart, ...) is `update.ts`'s own test file's job, not
// this screen's.
// =============================================================================
vi.mock('../../../deploy/update.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../deploy/update.js')>();
  return { ...actual, runUpdate: vi.fn() };
});

import { runUpdate } from '../../../deploy/update.js';
import { lookUpRelease, performUpdate, refField, versionField } from './update.js';

const runUpdateMock = vi.mocked(runUpdate);

beforeEach(() => {
  runUpdateMock.mockReset();
  runUpdateMock.mockResolvedValue({
    changed: true,
    commitSha: 'a'.repeat(40),
    journalPath: '/tmp/appctl-update.log',
    durationMs: 1,
  });
});

/** A deploy root whose checkout carries every versioned manifest at `version`. */
function deployRootWithVersion(version: string): string {
  const deployRoot = mkdtempSync(join(tmpdir(), 'appctl-update-screen-'));
  for (const relative of VERSIONED_MANIFESTS) {
    const manifestPath = join(deployRoot, 'repo', relative);
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({ name: 'x', version }));
  }
  return deployRoot;
}

describe('refField', () => {
  it('prefills __ref from the recorded state', () => {
    const field = refField({ ref: 'release/9.0' } as unknown as DeployState);

    expect(field).toMatchObject({ key: '__ref', placeholder: 'release/9.0', prefilled: true });
  });

  it('has nothing to prefill without a record', () => {
    expect(refField(undefined)).toMatchObject({ key: '__ref', placeholder: '', prefilled: false });
  });
});

describe('versionField', () => {
  const field = versionField({ floor: '2.3.4', suggested: '2.4.0' });
  const validate = (value: string) => {
    if (field.validate === undefined) throw new Error('the __app_version field lost its validate');
    return field.validate(value);
  };

  it('offers the suggestion, and says what a typed version must be above', () => {
    expect(field).toMatchObject({ key: '__app_version', placeholder: '2.4.0', prefilled: false });
    expect(field.help).toContain('Enter takes 2.4.0');
    expect(field.help).toContain('above 2.3.4');
  });

  it('accepts empty, the suggestion, and anything above the floor', () => {
    for (const value of ['', '2.4.0', '2.3.5', '3.0.0']) expect(validate(value), value).toBeUndefined();
  });

  it('rejects a version that is not above the floor', () => {
    expect(validate('2.3.4')).toBe('2.3.4 is already taken. Use 2.4.0 or another version above 2.3.4.');
    expect(validate('1.0.0')).toBe('1.0.0 is older than 2.3.4. Use 2.4.0 or another version above 2.3.4.');
  });

  it('rejects a malformed version outright', () => {
    expect(validate('not-a-version')).toMatch(/not a version/);
  });
});

describe('lookUpRelease', () => {
  /** A fake git: `published` is the manifest version of the remote's `main`. */
  function gitOf(published: string | undefined, fetchFails = false): typeof runCommand {
    return (async (argv: readonly string[]) => {
      const answer = (stdout: string, exitCode = 0) => ({
        argv: [...argv],
        cwd: '/',
        exitCode,
        stdout,
        stderr: '',
        durationMs: 0,
        timedOut: false,
      });
      if (argv[1] === 'fetch' && fetchFails) throw new Error('could not resolve host');
      if (argv[1] === 'rev-parse') {
        return argv.at(-1)?.includes('nope') ? answer('', 1) : answer('a'.repeat(40));
      }
      if (argv[1] === 'show' && published !== undefined) return answer(JSON.stringify({ version: published }));
      return answer('', argv[1] === 'show' ? 128 : 0);
    }) as typeof runCommand;
  }

  const state = { ref: 'main', commitSha: 'b'.repeat(40) } as unknown as DeployState;

  it('judges against the published version of the ref, the tracked one when empty', async () => {
    const result = await lookUpRelease(deployRootWithVersion('1.0.0'), state, '', gitOf('1.5.1'));

    expect(result).toEqual({ kind: 'release', floor: '1.5.1', suggested: '1.5.2', note: 'main is at 1.5.1.' });
  });

  it('answers unknown-ref with the message', async () => {
    const result = await lookUpRelease(deployRootWithVersion('1.0.0'), state, 'nope', gitOf('1.5.1'));

    expect(result).toEqual({ kind: 'unknown-ref', message: 'The remote has no ref nope' });
  });

  it('falls back to this server, and says so, when the remote cannot be reached', async () => {
    const result = await lookUpRelease(deployRootWithVersion('2.3.4'), state, '', gitOf('9.0.0', true));

    expect(result).toMatchObject({ kind: 'release', floor: '2.3.4', suggested: '2.3.5' });
    expect(result).toHaveProperty('note', expect.stringContaining('judging against this server only'));
  });
});

describe('performUpdate: the __app_version passthrough', () => {
  const target = {
    name: { resolved: 'demo', display: 'demo' },
    settings: {
      deployRoot: '/tmp/appctl-update-screen-deploy',
      proxyRoot: '/tmp/appctl-update-screen-proxy',
      bindPort: 3535,
      proxyContainer: 'proxy-nginx',
      proxyMode: 'auto' as const,
    },
    state: undefined,
  };

  function answersWith(appVersion: string | undefined): ReadonlyMap<string, string> {
    const answers = new Map<string, string>([['__ref', '']]);
    if (appVersion !== undefined) answers.set('__app_version', appVersion);
    return answers;
  }

  async function run(appVersion: string | undefined): Promise<UpdateOptions> {
    await performUpdate(
      target,
      answersWith(appVersion),
      new Set(),
      new AbortController().signal,
      {},
    );
    const call = runUpdateMock.mock.calls.at(-1);
    if (call === undefined) throw new Error('runUpdate was not called');
    return call[0];
  }

  it('includes appVersion, exactly as typed, when the field was filled in', async () => {
    const options = await run('2.3.5');
    expect(options.appVersion).toBe('2.3.5');
  });

  it('omits appVersion entirely when the field was left empty - "the suggestion was fine"', async () => {
    const options = await run('');
    expect(options).not.toHaveProperty('appVersion');
  });

  it('omits appVersion when the field was never in the answers at all', async () => {
    const options = await run(undefined);
    expect(options).not.toHaveProperty('appVersion');
  });

  it('still passes ref the same way - unaffected by the new field', async () => {
    const answers = new Map([['__ref', 'v2.0.0']]);
    await performUpdate(target, answers, new Set(), new AbortController().signal, {});

    const call = runUpdateMock.mock.calls.at(-1);
    expect(call?.[0].ref).toBe('v2.0.0');
  });
});
