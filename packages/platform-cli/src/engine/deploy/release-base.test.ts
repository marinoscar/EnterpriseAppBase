import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { UsageError } from '../errors.js';
import { resetAppDirForTests, setAppDir } from './app-dir.js';
import { VERSIONED_MANIFESTS } from './app-version.js';
import { deployInfoPath } from './deploy-info.js';
import { runCommand } from './executor.js';
import {
  UnknownRefError,
  assertRequestedVersion,
  deployedReleaseVersion,
  localReleaseBase,
  readReleaseBase,
} from './release-base.js';
import type { DeployState } from './state.js';

// Real git: a bare "remote", a checkout of it under `<deployRoot>/repo`, and a
// second clone that publishes what the checkout has not fetched yet (#1260).

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.test',
    },
  }).trim();
}

interface World {
  deployRoot: string;
  checkout: string;
  remote: string;
  /** The commit the checkout sits on. */
  deployedSha: string;
  /** Commits `version` into the manifests (under `dir`) and pushes; returns the sha. */
  publish(version: string, subject: string): string;
  state(overrides?: Partial<DeployState>): DeployState;
  /** Writes the `info.json` a run leaves behind. */
  info(version: string | null, commitSha: string): void;
}

function makeWorld(options: { version?: string; dir?: string } = {}): World {
  const root = mkdtempSync(join(tmpdir(), 'appctl-release-base-'));
  const remote = join(root, 'remote.git');
  const author = join(root, 'author');
  const deployRoot = join(root, 'deploy');
  const checkout = join(deployRoot, 'repo');
  const dir = options.dir ?? '';
  mkdirSync(deployRoot, { recursive: true });
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', remote);
  git(root, 'clone', '--quiet', remote, author);
  git(author, 'checkout', '--quiet', '-B', 'main');

  const publish = (version: string, subject: string): string => {
    for (const manifest of VERSIONED_MANIFESTS) {
      const path = join(author, dir, manifest);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ name: 'x', version }, null, 2)}\n`);
    }
    git(author, 'add', '-A');
    git(author, 'commit', '--quiet', '--allow-empty', '-m', subject);
    git(author, 'push', '--quiet', 'origin', 'main');
    return git(author, 'rev-parse', 'HEAD');
  };

  const deployedSha = publish(options.version ?? '1.5.0', 'chore: first');
  git(root, 'clone', '--quiet', remote, checkout);

  return {
    deployRoot,
    checkout,
    remote,
    deployedSha,
    publish,
    state: (overrides = {}) =>
      ({
        ref: 'main',
        commitSha: deployedSha,
        deployedHead: deployedSha,
        deployRoot,
        ...overrides,
      }) as unknown as DeployState,
    info: (version, commitSha) => {
      const path = deployInfoPath(deployRoot);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ schema: 1, app: { version, commitSha } }));
    },
  };
}

const read = (world: World, extra: { ref?: string; state?: DeployState | undefined } = {}) =>
  readReleaseBase({
    deployRoot: world.deployRoot,
    state: 'state' in extra ? extra.state : world.state(),
    ...(extra.ref === undefined ? {} : { ref: extra.ref }),
    runCommand,
  });

const judge = (world: World, requested: string, extra: { rebuildAnyway?: boolean; ref?: string } = {}) =>
  assertRequestedVersion({
    deployRoot: world.deployRoot,
    state: world.state(),
    requested,
    runCommand,
    ...extra,
  });

afterEach(() => resetAppDirForTests());

describe('deployedReleaseVersion', () => {
  it('is the version info.json reports for the recorded commit', () => {
    const world = makeWorld();
    world.info('1.6.0', world.deployedSha);

    expect(deployedReleaseVersion(world.deployRoot, world.state())).toBe('1.6.0');
  });

  it('ignores an info.json written by a run that did not finish', () => {
    const world = makeWorld();
    world.info('1.6.0', 'f'.repeat(40));

    expect(deployedReleaseVersion(world.deployRoot, world.state())).toBeUndefined();
  });

  it('is undefined without a state, without a file, and for what is not a version', () => {
    const world = makeWorld();
    expect(deployedReleaseVersion(world.deployRoot, world.state())).toBeUndefined();

    world.info('1.6.0', world.deployedSha);
    expect(deployedReleaseVersion(world.deployRoot, undefined)).toBeUndefined();

    world.info('1.6.0-rc.1', world.deployedSha);
    expect(deployedReleaseVersion(world.deployRoot, world.state())).toBeUndefined();

    world.info(null, world.deployedSha);
    expect(deployedReleaseVersion(world.deployRoot, world.state())).toBeUndefined();

    writeFileSync(deployInfoPath(world.deployRoot), 'not json');
    expect(deployedReleaseVersion(world.deployRoot, world.state())).toBeUndefined();
  });
});

describe('readReleaseBase', () => {
  it('reads the number the remote already carries, not the checkout on disk (the reported bug)', async () => {
    const world = makeWorld({ version: '1.5.0' });
    world.info('1.5.0', world.deployedSha);
    const sha = world.publish('1.5.1', 'fix: something');

    const base = await read(world);

    expect(base).toEqual({
      ref: 'main',
      sha,
      targetVersion: '1.5.1',
      deployedVersion: '1.5.0',
      floor: '1.5.1',
      suggested: '1.5.2',
    });
    await expect(judge(world, '1.5.1')).rejects.toThrow(
      '1.5.1 is already taken. Use 1.5.2 or another version above 1.5.1.',
    );
    await expect(judge(world, '1.5.2')).resolves.toBeUndefined();
    // Looking changes nothing on disk.
    expect(git(world.checkout, 'rev-parse', 'HEAD')).toBe(world.deployedSha);
    expect(git(world.checkout, 'status', '--porcelain')).toBe('');
  });

  it('takes the deployed version as the floor when a bump was never pushed', async () => {
    const world = makeWorld({ version: '1.5.0' });
    world.info('1.7.0', world.deployedSha);
    world.publish('1.5.0', 'fix: something');

    const base = await read(world);

    expect(base).toMatchObject({ targetVersion: '1.5.0', deployedVersion: '1.7.0', floor: '1.7.0', suggested: '1.7.1' });
    await expect(judge(world, '1.6.0')).rejects.toThrow(/1\.6\.0 is older than 1\.7\.0\. Use 1\.7\.1/);
  });

  it('suggests a minor bump for a feat since the last deploy, never a major one', async () => {
    const world = makeWorld();
    world.publish('1.5.0', 'feat(api)!: breaking');
    world.publish('1.5.0', 'fix: after it');

    expect((await read(world)).suggested).toBe('1.6.0');
  });

  it('counts commits from commitSha when the state has no deployedHead', async () => {
    const world = makeWorld();
    world.publish('1.5.0', 'feat: new');
    const state = world.state();
    delete (state as { deployedHead?: string }).deployedHead;

    expect((await read(world, { state })).suggested).toBe('1.6.0');
  });

  it('suggests a patch when the deployed commit is unknown to git', async () => {
    const world = makeWorld();
    world.publish('1.5.0', 'feat: new');

    const base = await read(world, { state: world.state({ deployedHead: 'f'.repeat(40) }) });

    expect(base.suggested).toBe('1.5.1');
  });

  it('resolves a branch, a tag and a sha', async () => {
    const world = makeWorld();
    const tagged = world.publish('2.0.0', 'chore: two');
    git(join(world.remote, '..', 'author'), 'tag', 'v2.0.0');
    git(join(world.remote, '..', 'author'), 'push', '--quiet', 'origin', 'v2.0.0');
    world.publish('3.0.0', 'chore: three');

    expect((await read(world, { ref: 'main' })).targetVersion).toBe('3.0.0');
    expect(await read(world, { ref: 'v2.0.0' })).toMatchObject({ sha: tagged, targetVersion: '2.0.0' });
    expect(await read(world, { ref: tagged })).toMatchObject({ sha: tagged, targetVersion: '2.0.0' });
  });

  it('refuses a ref the remote does not have', async () => {
    const world = makeWorld();

    const failure = await read(world, { ref: 'nope' }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UnknownRefError);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe('The remote has no ref nope');
  });

  it('reads the manifests under deploy.appDir', async () => {
    setAppDir('console');
    const world = makeWorld({ dir: 'console', version: '4.1.0' });
    world.publish('4.2.0', 'chore: release');

    expect(await read(world)).toMatchObject({ targetVersion: '4.2.0', floor: '4.2.0', suggested: '4.2.1' });
  });

  it('falls through to a later manifest when the first cannot be read', async () => {
    const world = makeWorld();
    const author = join(world.remote, '..', 'author');
    writeFileSync(join(author, VERSIONED_MANIFESTS[0]), 'not json');
    git(author, 'commit', '--quiet', '-am', 'chore: break the first');
    git(author, 'push', '--quiet', 'origin', 'main');

    expect((await read(world)).targetVersion).toBe('1.5.0');
  });

  it('throws the git error, not UnknownRefError, when the remote cannot be reached', async () => {
    const world = makeWorld();
    git(world.checkout, 'remote', 'set-url', 'origin', join(world.deployRoot, 'gone.git'));

    const failure = await read(world).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(UnknownRefError);
    expect(failure).not.toBeInstanceOf(UsageError);
  });
});

describe('localReleaseBase', () => {
  it('judges against the checkout and what the server runs, without the remote', () => {
    const world = makeWorld({ version: '1.5.0' });
    expect(localReleaseBase(world.deployRoot, world.state())).toEqual({ floor: '1.5.0', suggested: '1.5.1' });

    world.info('1.7.0', world.deployedSha);
    expect(localReleaseBase(world.deployRoot, world.state())).toEqual({ floor: '1.7.0', suggested: '1.7.1' });
  });
});

describe('assertRequestedVersion', () => {
  it('refuses what is not a version before touching git', async () => {
    await expect(
      assertRequestedVersion({
        deployRoot: '/nowhere',
        state: undefined,
        requested: '1.4',
        runCommand: () => Promise.reject(new Error('git must not run')),
      }),
    ).rejects.toThrow('1.4 is not a version. Use three numbers, such as 1.4.0.');
  });

  it('says nothing when the remote has nothing new, whatever the number', async () => {
    const world = makeWorld({ version: '1.5.0' });

    await expect(judge(world, '1.0.0')).resolves.toBeUndefined();
  });

  it('judges an unchanged remote when the run rebuilds anyway', async () => {
    const world = makeWorld({ version: '1.5.0' });

    await expect(judge(world, '1.5.0', { rebuildAnyway: true })).rejects.toThrow(UsageError);
  });

  it('does not report a connection problem as a version problem', async () => {
    const world = makeWorld();
    git(world.checkout, 'remote', 'set-url', 'origin', join(world.deployRoot, 'gone.git'));

    await expect(judge(world, '0.0.1')).resolves.toBeUndefined();
  });

  it('leaves an unknown ref to the fetch step', async () => {
    const world = makeWorld();

    await expect(judge(world, '0.0.1', { ref: 'nope' })).resolves.toBeUndefined();
  });
});
