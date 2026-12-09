import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CommandResult } from '../executor.js';
import { makeDeployment } from '../testing/runner-fixtures.js';

import { runnerInfoSchema } from '@marinoscar/platform-contract/software-update';

import { installRunner, quoteExecArg, readRunnerInfo, renderRunnerUnits, resolveRunnerAccount, uninstallRunner } from './install.js';

const ok: CommandResult = { argv: [], cwd: '/', exitCode: 0, stdout: '', stderr: '', durationMs: 0, timedOut: false };

function setup(): { deployRoot: string; unitDir: string; runCommand: ReturnType<typeof vi.fn>; common: Parameters<typeof installRunner>[0] } {
  const { deployRoot } = makeDeployment();
  const unitDir = mkdtempSync(join(tmpdir(), 'units-'));
  const runCommand = vi.fn(async () => ok);
  return {
    deployRoot,
    unitDir,
    runCommand,
    common: {
      deployRoot,
      unitDir,
      runCommand: runCommand as never,
      isRoot: true,
      nodePath: '/usr/bin/node',
      scriptPath: '/opt/cli/bin/appctl.js',
      pathEnv: '/usr/bin:/bin',
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    },
  };
}

describe('installRunner', () => {
  it('writes the .path and .service units, reloads, enables, and records runner.json', async () => {
    const { deployRoot, unitDir, runCommand, common } = setup();
    const info = await installRunner(common);

    expect(info.unitName).toBe('compose-update'); // no recorded compose project: the legacy name
    const path = readFileSync(join(unitDir, 'compose-update.path'), 'utf8');
    const service = readFileSync(join(unitDir, 'compose-update.service'), 'utf8');
    expect(path).toContain(`PathExistsGlob=${join(deployRoot, 'update-spool', 'requests', '*.json')}`);
    expect(path).toContain('Unit=compose-update.service');
    expect(path).toContain('WantedBy=multi-user.target');
    expect(service).toContain('Type=oneshot');
    expect(service).toContain(`ExecStart=/usr/bin/node /opt/cli/bin/appctl.js deploy runner process --root ${deployRoot}`);
    expect(service).toContain('Environment="PATH=/usr/bin:/bin"');

    expect(runCommand.mock.calls.map((call) => call[0])).toEqual([
      ['systemctl', 'daemon-reload'],
      ['systemctl', 'enable', '--now', 'compose-update.path'],
    ]);
    expect(readRunnerInfo(join(deployRoot, 'update-spool', 'runner.json'))).toEqual(info);
    expect(info).toMatchObject({ v: 1, cliName: 'appctl', cliPath: '/opt/cli/bin/appctl.js', nodePath: '/usr/bin/node', deployRoot });
  });

  it('is idempotent: a second install rewrites the same files', async () => {
    const { unitDir, common } = setup();
    await installRunner(common);
    const first = readFileSync(join(unitDir, 'compose-update.service'), 'utf8');
    await installRunner(common);
    expect(readFileSync(join(unitDir, 'compose-update.service'), 'utf8')).toBe(first);
  });

  it('refuses to run without root and writes nothing', async () => {
    const { unitDir, runCommand, common } = setup();
    await expect(installRunner({ ...common, isRoot: false })).rejects.toThrow(/root/);
    expect(existsSync(join(unitDir, 'compose-update.path'))).toBe(false);
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe('uninstallRunner', () => {
  it('disables and removes the units and runner.json', async () => {
    const { deployRoot, unitDir, runCommand, common } = setup();
    await installRunner(common);
    runCommand.mockClear();

    const result = await uninstallRunner(common);

    expect(result).toEqual({ unitName: 'compose-update', removed: true });
    expect(existsSync(join(unitDir, 'compose-update.path'))).toBe(false);
    expect(existsSync(join(unitDir, 'compose-update.service'))).toBe(false);
    expect(existsSync(join(deployRoot, 'update-spool', 'runner.json'))).toBe(false);
    expect(runCommand.mock.calls.map((call) => call[0])).toEqual([
      ['systemctl', 'disable', '--now', 'compose-update.path'],
      ['systemctl', 'stop', 'compose-update.service'],
      ['systemctl', 'daemon-reload'],
    ]);
  });

  it('reports nothing removed when nothing was installed', async () => {
    const { common } = setup();
    expect((await uninstallRunner(common)).removed).toBe(false);
  });
});

describe('unit rendering', () => {
  it('quotes arguments with spaces or specials for ExecStart', () => {
    expect(quoteExecArg('/opt/a b/x')).toBe('"/opt/a b/x"');
    expect(quoteExecArg('/opt/app/x')).toBe('/opt/app/x');
    expect(quoteExecArg('50%')).toBe('"50%%"');
    const { service } = renderRunnerUnits({ unitName: 'u', description: 'd', nodePath: '/n', scriptPath: '/s', deployRoot: '/with space', requestsGlob: '/g/*.json', pathEnv: '/bin' });
    expect(service).toContain('--root "/with space"');
  });
});

describe('the runner runs as the deployment owner (#1241)', () => {
  const account = { name: 'op', group: 'opgrp', home: '/home/op', uid: 1001, gid: 1002 };

  it('renders User, Group and HOME only for a non-root owner', () => {
    const input = { unitName: 'u', description: 'd', nodePath: '/n', scriptPath: '/s', deployRoot: '/r', requestsGlob: '/r/*.json', pathEnv: '/bin' };
    const withUser = renderRunnerUnits({ ...input, account }).service;
    expect(withUser).toContain('User=op');
    expect(withUser).toContain('Group=opgrp');
    expect(withUser).toContain('Environment="HOME=/home/op"');
    expect(withUser).toContain('Environment="PATH=/bin"');
    expect(renderRunnerUnits(input).service).not.toContain('User=');
  });

  it('resolves the owner of repo, then deployRoot; root stays root', () => {
    const lookupUser = () => account;
    expect(resolveRunnerAccount('/d', { statOwner: (p) => (p === '/d/repo' ? { uid: 1001, gid: 1002 } : undefined), lookupUser })).toEqual(account);
    expect(resolveRunnerAccount('/d', { statOwner: (p) => (p === '/d' ? { uid: 1001, gid: 1002 } : undefined), lookupUser })).toEqual(account);
    expect(resolveRunnerAccount('/d', { statOwner: () => ({ uid: 0, gid: 0 }), lookupUser })).toBeUndefined();
  });

  it('installs the user into the unit and runner.json and chowns the spool', async () => {
    const { deployRoot, unitDir, common } = setup();
    const chown = vi.fn();
    const info = await installRunner({ ...common, statOwner: () => ({ uid: 1001, gid: 1002 }), lookupUser: () => account, chown });
    expect(info.user).toBe('op');
    expect(readFileSync(join(unitDir, 'compose-update.service'), 'utf8')).toContain('User=op');
    const chowned = chown.mock.calls.map((call) => call[0]);
    const spool = join(deployRoot, 'update-spool');
    expect(chowned).toEqual(expect.arrayContaining([spool, join(spool, 'requests'), join(spool, 'runs'), join(spool, 'runner.json'), join(spool, 'runner.lock')]));
    expect(chown.mock.calls.every((call) => call[1] === 1001 && call[2] === 1002)).toBe(true);
  });

  it('accepts an old runner.json without a user', () => {
    const old = { v: 1, cliName: 'a', cliVersion: '1', cliPath: '/c', nodePath: '/n', deployRoot: '/d', unitName: 'u', installedAt: '2026-01-01T00:00:00.000Z' };
    expect(runnerInfoSchema.safeParse(old).success).toBe(true);
    expect(runnerInfoSchema.safeParse({ ...old, user: 'op' }).success).toBe(true);
  });
});
