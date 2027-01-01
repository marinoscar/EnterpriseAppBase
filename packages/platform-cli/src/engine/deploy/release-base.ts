import { readFileSync } from 'node:fs';

import { releaseBumpFor, releaseVersionFloor, nextReleaseVersion, releaseVersionProblem } from '@marinoscar/platform-contract/software-update';

import { UsageError } from '../errors.js';
import { currentVersion, isPlainVersion, versionedManifests } from './app-version.js';
import { nonInteractiveGitEnv } from './checks/source.js';
import { deployInfoPath } from './deploy-info.js';
import type { runCommand as defaultRunCommand } from './executor.js';
import type { Redactor } from './journal.js';
import type { DeployState } from './state.js';
import { checkoutPathFor } from './version-step.js';

// =============================================================================
// What a new release version must be above, known BEFORE anything is deployed
// =============================================================================
//
// The version step judges a number against the manifests of the code being
// deployed. That code is on the remote, so judging a typed version against the
// checkout on disk (the PREVIOUS deploy) accepted numbers the step then refused
// minutes later (#1260). Everything that asks for a version asks here first:
// one `git fetch` and a few local reads.
// =============================================================================

/** What {@link readReleaseBase} needs. */
export interface ReleaseBaseOptions {
  deployRoot: string;
  /** The recorded state. */
  state: DeployState | undefined;
  /** The ref to deploy; absent is the tracked one. */
  ref?: string | undefined;
  /** Every git call goes through this (argv, no shell). */
  runCommand: typeof defaultRunCommand;
  redact?: Redactor | undefined;
}

/** The code an update would deploy, and the versions around it. */
export interface ReleaseBase {
  ref: string;
  /** The remote commit of `ref`. */
  sha: string;
  /** The version in that commit's manifests. */
  targetVersion?: string | undefined;
  /** The version this deployment runs. */
  deployedVersion?: string | undefined;
  /** What a new version must be above. */
  floor: string;
  /** What an automatic bump would choose. */
  suggested: string;
}

/** `ref` is not a branch, tag or commit of the remote. */
export class UnknownRefError extends UsageError {}

/**
 * The version this deployment runs, from its `info.json`.
 *
 * `undefined` when the document was written by a run that did not finish (its
 * commit is not the recorded one): retrying that run with the same number must
 * work.
 */
export function deployedReleaseVersion(deployRoot: string, state: DeployState | undefined): string | undefined {
  try {
    const info = JSON.parse(readFileSync(deployInfoPath(deployRoot), 'utf8')) as {
      app?: { version?: unknown; commitSha?: unknown } | null;
    };
    const version = info.app?.version;
    if (typeof version !== 'string' || !isPlainVersion(version)) return undefined;
    return state !== undefined && info.app?.commitSha === state.commitSha ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fetches, then reads the version in the code `ref` points at.
 *
 * @throws UnknownRefError when the remote has no such ref; the git error when the fetch fails.
 */
export async function readReleaseBase(options: ReleaseBaseOptions): Promise<ReleaseBase> {
  const cwd = checkoutPathFor(options.deployRoot);
  const run = async (args: readonly string[], allowFailure: boolean): Promise<string | undefined> => {
    const result = await options.runCommand(['git', ...args], {
      cwd,
      timeoutMs: 120_000,
      env: nonInteractiveGitEnv(),
      ...(options.redact === undefined ? {} : { redact: options.redact }),
      ...(allowFailure ? { allowExitCodes: [1, 128] } : {}),
    });
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  };
  const probe = async (args: readonly string[]): Promise<string | undefined> => {
    try {
      return await run(args, true);
    } catch {
      return undefined;
    }
  };

  await run(['fetch', '--tags', '--force', '--prune', 'origin'], false);

  const ref = options.ref ?? options.state?.ref;
  if (ref === undefined) throw new Error('The deployment records no ref to compare with');

  // A branch is `origin/<ref>`, a tag `refs/tags/<ref>`, a sha itself.
  let sha: string | undefined;
  for (const candidate of [`refs/remotes/origin/${ref}^{commit}`, `refs/tags/${ref}^{commit}`, `${ref}^{commit}`]) {
    sha = await probe(['rev-parse', '--verify', '--quiet', candidate]);
    if (sha) break;
  }
  if (!sha) throw new UnknownRefError(`The remote has no ref ${ref}`);

  let targetVersion: string | undefined;
  for (const manifest of versionedManifests()) {
    const raw = await probe(['show', `${sha}:${manifest}`]);
    try {
      const version = (JSON.parse(raw ?? '') as { version?: unknown }).version;
      if (typeof version === 'string' && isPlainVersion(version)) {
        targetVersion = version;
        break;
      }
    } catch {
      // Absent or not JSON: the next manifest answers, as `currentVersion` does.
    }
  }

  const deployedVersion = deployedReleaseVersion(options.deployRoot, options.state);
  // A repository with no version starts at 1.0.0, as `currentVersion` does.
  const floor = releaseVersionFloor(targetVersion ?? '1.0.0', deployedVersion) ?? '1.0.0';
  return {
    ref,
    sha,
    targetVersion,
    deployedVersion,
    floor,
    suggested: nextReleaseVersion(floor, releaseBumpFor(await subjectsSince(probe, options.state, sha))),
  };
}

/** The same answer from this server alone, for when the remote cannot be reached. */
export function localReleaseBase(
  deployRoot: string,
  state: DeployState | undefined,
): { floor: string; suggested: string } {
  const current = currentVersion(checkoutPathFor(deployRoot));
  const floor = releaseVersionFloor(current, deployedReleaseVersion(deployRoot, state)) ?? current;
  return { floor, suggested: nextReleaseVersion(floor) };
}

/** Commit subjects between the deployed revision and `target`; none when that cannot be told. */
async function subjectsSince(
  probe: (args: readonly string[]) => Promise<string | undefined>,
  state: DeployState | undefined,
  target: string,
): Promise<string[]> {
  const from = state?.deployedHead || state?.commitSha;
  if (!from) return [];
  const log = await probe(['log', '--format=%s', `${from}..${target}`]);
  return (log ?? '').split('\n').filter((line) => line !== '');
}

/**
 * Refuses a requested version that the `version` step would refuse later.
 *
 * Runs before anything is changed. A remote that cannot be reached is not
 * judged here: the fetch step reports that properly.
 *
 * @throws UsageError naming the version to use.
 */
export async function assertRequestedVersion(
  options: ReleaseBaseOptions & { requested: string; rebuildAnyway?: boolean | undefined },
): Promise<void> {
  const malformed = releaseVersionProblem(options.requested, undefined);
  if (malformed !== undefined) throw new UsageError(malformed);

  let base: ReleaseBase;
  try {
    base = await readReleaseBase(options);
  } catch {
    return;
  }
  // Nothing new to deploy: the run ends as "already up to date", whatever the number.
  if (options.rebuildAnyway !== true && base.sha === options.state?.deployedHead) return;
  const problem = releaseVersionProblem(options.requested, base.floor, base.suggested);
  if (problem !== undefined) throw new UsageError(problem);
}
