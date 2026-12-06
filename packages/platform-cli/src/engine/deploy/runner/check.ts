import { readFileSync } from 'node:fs';

import type { CheckResult } from '@marinoscar/platform-contract/software-update';

import { nonInteractiveGitEnv } from '../checks/source.js';
import { currentVersion, suggestNext } from '../app-version.js';
import { deployInfoPath } from '../deploy-info.js';
import type { Redactor } from '../journal.js';
import type { runCommand as defaultRunCommand } from '../executor.js';
import { readState } from '../state.js';
import { checkoutPathFor } from '../version-step.js';

const TAGS_SHOWN = 20;

/** What {@link runCheck} needs. */
export interface CheckOptions {
  /** The deployment folder. */
  deployRoot: string;
  /** The check request's run id. */
  runId: string;
  /** Every git call goes through this (argv, no shell). */
  runCommand: typeof defaultRunCommand;
  /** Redacts secrets from an error message. */
  redact: Redactor;
  /** The clock; a test seam. */
  now?: (() => Date) | undefined;
}

/**
 * What is deployed and what the remote has: a fetch, the remote head of the
 * tracked ref, how far behind the deployment is, the newest tags and the
 * version the terminal UI would suggest. Never throws: a failure is a result
 * with `ok: false`.
 *
 * @stability experimental
 */
export async function runCheck(options: CheckOptions): Promise<CheckResult> {
  const now = options.now ?? (() => new Date());
  const checkout = checkoutPathFor(options.deployRoot);
  const git = async (args: readonly string[], allowFailure = false): Promise<string | undefined> => {
    try {
      const result = await options.runCommand(['git', ...args], {
        cwd: checkout,
        timeoutMs: 120_000,
        env: nonInteractiveGitEnv(),
        redact: options.redact,
        ...(allowFailure ? { allowExitCodes: [1, 128] } : {}),
      });
      return result.exitCode === 0 ? result.stdout.trim() : undefined;
    } catch (error) {
      if (allowFailure) return undefined;
      throw error;
    }
  };

  const base = { v: 1 as const, runId: options.runId, checkedAt: now().toISOString() };
  const state = safely(() => readState(options.deployRoot));
  const deployedSha = state?.deployedHead || state?.commitSha || undefined;
  const version = deployedVersion(options.deployRoot, checkout);
  const deployed = {
    ...(state?.ref === undefined ? {} : { ref: state.ref }),
    ...(deployedSha === undefined ? {} : { sha: deployedSha }),
    ...(version === undefined ? {} : { version }),
  };

  try {
    await git(['fetch', '--tags', '--force', '--prune', 'origin']);
    const ref = state?.ref;
    if (ref === undefined) throw new Error('The deployment records no ref to compare with');

    // A branch is `origin/<ref>`, a tag `refs/tags/<ref>`, a sha itself.
    let remoteSha: string | undefined;
    for (const candidate of [`refs/remotes/origin/${ref}^{commit}`, `refs/tags/${ref}^{commit}`, `${ref}^{commit}`]) {
      remoteSha = await git(['rev-parse', '--verify', '--quiet', candidate], true);
      if (remoteSha) break;
    }
    if (!remoteSha) throw new Error(`The remote has no ref ${ref}`);

    const behind = await git(['rev-list', '--count', `${deployedSha ?? 'HEAD'}..${remoteSha}`], true);
    const commitsBehind = Number.parseInt(behind ?? '', 10);
    const tags = (await git(['tag', '--sort=-creatordate'], true)) ?? '';
    const latestTags = tags
      .split('\n')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0)
      .slice(0, TAGS_SHOWN);

    return {
      ...base,
      ok: true,
      deployed,
      remote: { ref, sha: remoteSha, commitsBehind: Number.isFinite(commitsBehind) ? commitsBehind : 0, latestTags },
      ...(version === undefined ? {} : { suggestedVersion: suggestNext(version) }),
    };
  } catch (error) {
    return {
      ...base,
      ok: false,
      error: { code: 'CHECK_FAILED', message: options.redact(error instanceof Error ? error.message : String(error)) },
      deployed,
    };
  }
}

/** The version the deployment reports: its `info.json`, else the checkout's manifest. */
function deployedVersion(deployRoot: string, checkout: string): string | undefined {
  try {
    const info = JSON.parse(readFileSync(deployInfoPath(deployRoot), 'utf8')) as { version?: unknown };
    if (typeof info.version === 'string' && info.version.length > 0) return info.version;
  } catch {
    // No info.json yet: fall through to the manifest.
  }
  return safely(() => currentVersion(checkout));
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
