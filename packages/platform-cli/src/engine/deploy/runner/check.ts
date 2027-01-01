import type { CheckResult } from '@marinoscar/platform-contract/software-update';

import { currentVersion } from '../app-version.js';
import { nonInteractiveGitEnv } from '../checks/source.js';
import type { runCommand as defaultRunCommand } from '../executor.js';
import type { Redactor } from '../journal.js';
import { deployedReleaseVersion, readReleaseBase, UnknownRefError } from '../release-base.js';
import { readState } from '../state.js';
import { checkoutPathFor } from '../version-step.js';

const TAGS_SHOWN = 20;

/** What {@link runCheck} needs. */
export interface CheckOptions {
  /** The deployment folder. */
  deployRoot: string;
  /** The check request's run id. */
  runId: string;
  /** The ref to look at; absent is the tracked one. */
  ref?: string | undefined;
  /** Every git call goes through this (argv, no shell). */
  runCommand: typeof defaultRunCommand;
  /** Redacts secrets from an error message. */
  redact: Redactor;
  /** The clock; a test seam. */
  now?: (() => Date) | undefined;
}

/**
 * What is deployed and what the remote has: a fetch, the remote head of the
 * ref, how far behind the deployment is, the newest tags, what a new version
 * must be above and the version an automatic bump would choose. Never throws: a failure is a result
 * with `ok: false`.
 *
 * @stability experimental
 */
export async function runCheck(options: CheckOptions): Promise<CheckResult> {
  const now = options.now ?? (() => new Date());
  const checkout = checkoutPathFor(options.deployRoot);
  const git = async (args: readonly string[]): Promise<string | undefined> => {
    try {
      const result = await options.runCommand(['git', ...args], {
        cwd: checkout,
        timeoutMs: 120_000,
        env: nonInteractiveGitEnv(),
        redact: options.redact,
        allowExitCodes: [1, 128],
      });
      return result.exitCode === 0 ? result.stdout.trim() : undefined;
    } catch {
      return undefined;
    }
  };

  const base = { v: 1 as const, runId: options.runId, checkedAt: now().toISOString() };
  const state = safely(() => readState(options.deployRoot));
  const deployedSha = state?.deployedHead || state?.commitSha || undefined;
  const version = deployedReleaseVersion(options.deployRoot, state) ?? safely(() => currentVersion(checkout));
  const deployed = {
    ...(state?.ref === undefined ? {} : { ref: state.ref }),
    ...(deployedSha === undefined ? {} : { sha: deployedSha }),
    ...(version === undefined ? {} : { version }),
  };

  try {
    const release = await readReleaseBase({
      deployRoot: options.deployRoot,
      state,
      ref: options.ref,
      runCommand: options.runCommand,
      redact: options.redact,
    });

    const behind = await git(['rev-list', '--count', `${deployedSha ?? 'HEAD'}..${release.sha}`]);
    const commitsBehind = Number.parseInt(behind ?? '', 10);
    const latestTags = ((await git(['tag', '--sort=-creatordate'])) ?? '')
      .split('\n')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0)
      .slice(0, TAGS_SHOWN);

    return {
      ...base,
      ok: true,
      deployed,
      remote: {
        ref: release.ref,
        sha: release.sha,
        commitsBehind: Number.isFinite(commitsBehind) ? commitsBehind : 0,
        latestTags,
        ...(release.targetVersion === undefined ? {} : { version: release.targetVersion }),
      },
      suggestedVersion: release.suggested,
      versionFloor: release.floor,
    };
  } catch (error) {
    return {
      ...base,
      ok: false,
      error: {
        code: error instanceof UnknownRefError ? 'UNKNOWN_REF' : 'CHECK_FAILED',
        message: options.redact(error instanceof Error ? error.message : String(error)),
      },
      deployed,
    };
  }
}

function safely<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}
