import { describe, expect, it, vi } from 'vitest';

import type { CommandResult } from '../executor.js';

import { ensureRunner, runnerInstallCommand } from './ensure.js';

const result = (exitCode: number): CommandResult => ({ argv: [], cwd: '/', exitCode, stdout: '', stderr: '', durationMs: 0, timedOut: false });
const info = { v: 1 as const, cliName: 'appctl', cliVersion: '1', cliPath: '/c', nodePath: '/n', deployRoot: '/d', unitName: 'x-update', installedAt: '2026-01-01T00:00:00.000Z' };

const base = { deployRoot: '/opt/apps/shop', hasSpoolSecret: true, hasSystemctl: () => true, nodePath: '/n/bin/node', scriptPath: '/c/bin/appctl.js', pathEnv: '/n/bin:/usr/bin' };

describe('ensureRunner', () => {
  it('skips with --skip-update-runner, without systemctl, and without a spool', async () => {
    expect(await ensureRunner({ ...base, skip: true })).toEqual({ kind: 'skipped', reason: 'skipped with --skip-update-runner' });
    expect(await ensureRunner({ ...base, hasSystemctl: () => false })).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('systemctl') });
    expect(await ensureRunner({ ...base, hasSpoolSecret: false })).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('no update spool') });
  });

  it('installs in-process as root', async () => {
    const install = vi.fn(async () => info);
    const out = await ensureRunner({ ...base, isRoot: true, install });
    expect(out).toEqual({ kind: 'installed', how: 'in-process', unitName: 'x-update' });
    expect(install).toHaveBeenCalledOnce();
  });

  it('degrades a root install failure to a skip', async () => {
    const out = await ensureRunner({ ...base, isRoot: true, install: async () => { throw new Error('boom'); } });
    expect(out).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('boom') });
  });

  it('uses sudo -n with absolute paths when it is passwordless', async () => {
    const runCommand = vi.fn(async (..._argv: unknown[]) => result(0));
    const out = await ensureRunner({ ...base, isRoot: false, runCommand: runCommand as never });
    expect(out).toEqual({ kind: 'installed', how: 'sudo' });
    expect(runCommand.mock.calls.map((c) => c[0])).toEqual([
      ['sudo', '-n', 'true'],
      ['sudo', '-n', 'env', 'PATH=/n/bin:/usr/bin', '/n/bin/node', '/c/bin/appctl.js', 'deploy', 'runner', 'install', '--root', '/opt/apps/shop'],
    ]);
  });

  it('ends skipped with the exact absolute command when sudo needs a password', async () => {
    const runCommand = vi.fn(async (..._argv: unknown[]) => result(1));
    const out = await ensureRunner({ ...base, isRoot: false, runCommand: runCommand as never });
    expect(out.kind).toBe('skipped');
    const reason = (out as { reason: string }).reason;
    expect(reason).toContain('sudo env "PATH=$PATH" /n/bin/node /c/bin/appctl.js deploy runner install --root /opt/apps/shop');
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});

describe('runnerInstallCommand', () => {
  it('survives secure_path by passing PATH through env', () => {
    expect(runnerInstallCommand({ cliPath: '/x/appctl', deployRoot: '/a b' })).toBe(`sudo env "PATH=$PATH" /x/appctl deploy runner install --root '/a b'`);
  });
});
