import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';

import { render } from 'ink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VERSIONED_MANIFESTS } from '../../../deploy/app-version.js';
import type { runCommand } from '../../../deploy/executor.js';
import { DEPLOY_STATE_VERSION, deployStatePath } from '../../../deploy/state.js';
import { UpdateScreen } from './update.js';

// =============================================================================
// `deploy update`, as a screen: ref, then a look at the remote, then the
// version judged against it (#1260). Driven with ink's own `render`, like
// doctor.test.tsx. The apps root is a temporary folder and `runCommand` a fake
// git whose fetch can be held open, so the checking frame is readable.
// =============================================================================

const world = vi.hoisted(() => ({
  appsRoot: '',
  run: undefined as unknown as typeof runCommand,
}));

vi.mock('../../../deploy/layout.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../deploy/layout.js')>();
  return {
    ...actual,
    get DEFAULT_APPS_ROOT() {
      return world.appsRoot;
    },
  };
});

vi.mock('../../../deploy/executor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../deploy/executor.js')>();
  return { ...actual, runCommand: ((...args: Parameters<typeof runCommand>) => world.run(...args)) as typeof runCommand };
});

const ENTER = '\r';
const ERASE = '\x7f';
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

async function eventuallyContains(frame: () => string, text: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!frame().includes(text) && Date.now() < deadline) await settle(25);
  expect(frame()).toContain(text);
}

async function mount(located: string) {
  const stdout = Object.assign(new PassThrough(), { columns: 220, rows: 70, isTTY: true });
  let output = '';
  stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
    ref: () => undefined,
    unref: () => undefined,
  });
  const app = render(<UpdateScreen onDone={() => undefined} located={located} />, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await settle(200);
  return {
    frame: () => {
      const marker = output.lastIndexOf('╭');
      return marker === -1 ? output : output.slice(marker);
    },
    press: async (...keys: string[]) => {
      for (const key of keys) {
        stdin.write(key);
        await settle(120);
      }
    },
    unmount: () => app.unmount(),
  };
}

let work: string;
let harness: Awaited<ReturnType<typeof mount>> | undefined;
let releaseFetch: () => void;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'appctl-update-tui-'));
  world.appsRoot = work;
  const deployRoot = join(work, 'demo');
  for (const relative of VERSIONED_MANIFESTS) {
    mkdirSync(dirname(join(deployRoot, 'repo', relative)), { recursive: true });
    writeFileSync(join(deployRoot, 'repo', relative), JSON.stringify({ version: '1.5.0' }));
  }
  writeFileSync(
    deployStatePath(deployRoot),
    JSON.stringify({
      version: DEPLOY_STATE_VERSION,
      repoUrl: 'https://example.test/o/r',
      ref: 'main',
      commitSha: 'a'.repeat(40),
      bindPort: 3535,
      deployRoot,
      installedAt: '2026-01-01T00:00:00.000Z',
      lastDeployedAt: '2026-01-02T00:00:00.000Z',
      lastCommand: 'install',
      appctlVersion: '1.0.0',
    }),
  );

  const fetched = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  world.run = (async (argv: readonly string[]) => {
    const answer = (stdout: string, exitCode = 0) => ({
      argv: [...argv],
      cwd: '/',
      exitCode,
      stdout,
      stderr: '',
      durationMs: 0,
      timedOut: false,
    });
    if (argv[1] === 'fetch') await fetched;
    if (argv[1] === 'rev-parse') return argv.at(-1)?.includes('nope') ? answer('', 1) : answer('b'.repeat(40));
    if (argv[1] === 'show') return answer(JSON.stringify({ version: '1.5.1' }));
    return answer('');
  }) as typeof runCommand;
});

afterEach(() => {
  harness?.unmount();
  harness = undefined;
  rmSync(work, { recursive: true, force: true });
});

/** Name (prefilled) and Advanced ("Use these"): then the ref question. */
async function toRefQuestion() {
  harness = await mount('demo');
  await harness.press(ENTER, ENTER);
  await eventuallyContains(harness.frame, 'Branch, tag or commit to move to');
  return harness;
}

describe('the update screen', () => {
  it('checks the remote after the ref, then judges the version against it', async () => {
    const screen = await toRefQuestion();

    await screen.press(ENTER);
    await eventuallyContains(screen.frame, 'Checking which version is published');

    releaseFetch();
    await eventuallyContains(screen.frame, 'main is at 1.5.1.');
    expect(screen.frame()).toContain('Enter takes 1.5.2; your own must be above 1.5.1.');

    // The number the remote already carries is refused on the spot.
    await screen.press('1.5.1', ENTER);
    await eventuallyContains(screen.frame, '1.5.1 is already taken. Use 1.5.2');

    await screen.press(ERASE, ERASE, ERASE, ERASE, ERASE, ENTER);
    await eventuallyContains(screen.frame, '--no-cache');
  });

  it('goes back to the ref question with the message for an unknown ref', async () => {
    const screen = await toRefQuestion();
    releaseFetch();

    await screen.press('nope', ENTER);

    await eventuallyContains(screen.frame, 'The remote has no ref nope');
    expect(screen.frame()).toContain('Branch, tag or commit to move to');
    expect(screen.frame()).not.toContain('Enter takes');
  });
});
