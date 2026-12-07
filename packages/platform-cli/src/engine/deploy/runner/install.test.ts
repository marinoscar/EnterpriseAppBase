import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { CommandResult } from '../executor.js';
import { makeDeployment } from '../testing/runner-fixtures.js';

import { installRunner, quoteExecArg, readRunnerInfo, renderRunnerUnits, uninstallRunner } from './install.js';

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
