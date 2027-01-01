import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { appCheckoutPath } from './app-dir.js';

import { cliName, cliVersion } from '../identity.js';
import { PreconditionError, UsageError } from '../errors.js';
import {
  allChecks,
  listRegisteredDeployChecks,
  SOURCE_CHECK_IDS,
  checksPassed,
  databaseSettings,
  gitCredentialStateFor,
  readRoleAttributes,
  runChecks,
  runPsql,
  severityOf,
  type CheckContext,
} from './checks/index.js';
import { diffEnv, parseEnvExample, parseEnvFile, type EnvVarSpec } from './env-spec.js';
import { genuinelyNewKeys } from './env-absence.js';
import { effectiveGroups } from './compose-files.js';
import { adoptDeployment } from './adopt.js';
import { describeEvidence } from './deployment-evidence.js';
import { readEnvFile, writeEnvContents, writeEnvFile } from './env-file.js';
import {
  generateValue,
  metadataFor,
  needsAutoGenerate,
  type EnvGroup,
  type EnvVarMetadata,
} from './env-metadata.js';
import { runEnvWizard } from './env-wizard.js';
import { runCommand as defaultRunCommand, type CommandResult } from './executor.js';
import { reconcileEdgeConfig, parseSha256sum, edgeConfigFiles, type RunningRead } from './edge-config.js';
import {
  ensureApplicationRole,
  resolveAdminLogin,
  roleOptionsFrom,
  superuserAllowedFor,
  superuserConsequence,
  superuserRecord,
  type AppRoleOptions,
} from './app-role.js';
import { ensureDatabase } from './database.js';
import { collectHealth, isHealthy, waitForHealthy, type FetchLike } from './health.js';
import type { DeployHooks } from './hooks.js';
import { openJournal, type Journal } from './journal.js';
import {
  certificateStatus,
  describeProxyRuntime,
  installVhost,
  issueCertificate,
  resolveRecordedProxyRuntime,
  type ProxyMode,
  type ProxyTarget,
  type ResolvedProxyRuntime,
} from './proxy.js';
import {
  checkoutHead,
  ensureCheckout,
  isAlreadyDeployed,
  normaliseRepoUrl,
  resolveRepoTarget,
  type RepoTarget,
} from './repo.js';
import { explainComposeFailure } from './compose-hints.js';
import { reconcileComposeProject } from './compose-project.js';
import { listComposeContainers } from './compose-containers.js';
import { foreignContainers, planPortValues, readComposeFileTexts } from './free-ports.js';
import {
  NotInstalledError,
  appendHistory,
  readState,
  writeState,
  type DeployState,
  type HostFacts,
} from './state.js';
import { assertStackPortsFree, STACK_PORTS_STEP_ID } from './stack-ports-gate.js';
import { runPipeline, type DeployStep, type StepContext } from './steps/pipeline.js';
import { appStepContext } from './steps/app-step-context.js';
import { withRegisteredSteps } from './steps/registry.js';
import {
  checkoutPathFor,
  publishVersion,
  runVersionStep,
  stampAppVersion,
  type VersionStepResult,
} from './version-step.js';
import { assertRequestedVersion, deployedReleaseVersion } from './release-base.js';
import { writeDeployInfo, type DeployInfoInput } from './deploy-info.js';
import { ensureSpool, spoolPaths } from './runner/spool.js';
import { ensureRunner, type EnsureRunnerOptions } from './runner/ensure.js';
import { acquireHostLock, proxyRootOfDeployment } from './host-lock.js';
import { collectHostFacts } from './host-facts.js';
import { observeProxy, proxyInfoOf } from './run-record.js';
import {
  composeArgv,
  composeCwd,
  composeProjectFor,
  consentOptions,
  ensureStackNetworks,
  oauthSmokeTarget,
  reportOAuthSmoke,
  scheduleRenewal,
  secretsFrom,
} from './install.js';
import type { PromptContext } from '../prompt.js';

// =============================================================================
// `appctl deploy update`  (issue #182, epic #168)
// =============================================================================
//
// Installing is the rare operation; updating is the one performed weekly, often
// while something is already broken. It needs different behaviour from install,
// not a flag on it - the PRECONDITIONS ARE OPPOSITE. Install refuses when state
// exists; update refuses when it does not. One command with two contradictory
// guards is harder to reason about than two commands.
//
// TWO DECISIONS WORTH KNOWING ABOUT:
//
//   1. IT RE-SEEDS BY DEFAULT, which the shell scripts this replaces did not.
//      prisma/seed.ts is entirely upserts, and it is also how NEW PERMISSIONS
//      reach an existing deployment. A release that adds a permission and
//      grants it to the admin role does nothing on a server that never
//      re-seeds; the feature ships, the permission does not exist, and it
//      surfaces as a confusing 403 rather than as a deployment error.
//      --skip-seed restores the old behaviour.
//
//   2. THERE IS NO AUTOMATIC ROLLBACK. A partially-applied migration cannot be
//      undone by checking out the old code, and a tool that claims otherwise
//      causes worse outages than one that stops and reports. A failed update
//      leaves the previous SHA recorded and hands back the command to redeploy
//      it, which is an honest manual recovery path.
// =============================================================================

export interface UpdateOptions extends AppRoleOptions {
  deployRoot: string;
  ref?: string | undefined;
  force?: boolean | undefined;
  noCache?: boolean | undefined;
  nonInteractive?: boolean | undefined;
  skipSeed?: boolean | undefined;
  skipProxy?: boolean | undefined;
  /** Overrides the recorded proxy mode; absent means "as recorded, else detected". */
  proxyMode?: ProxyMode | undefined;
  /** Overrides the recorded proxy container name. */
  proxyContainer?: string | undefined;
  runCommand?: typeof defaultRunCommand | undefined;
  /** Says whether nothing listens on a loopback port (true = free). Test seam; defaults to a real bind. */
  portFree?: ((port: number) => Promise<boolean>) | undefined;
  hooks?: DeployHooks | undefined;
  promptContext?: PromptContext | undefined;
  cwd?: string | undefined;
  /** Values collected elsewhere; see InstallOptions.answers. */
  answers?: ReadonlyMap<string, string> | undefined;
  /**
   * Opt-in feature groups. Overrides the set recorded at install time; absent
   * means "whatever this deployment already enabled".
   */
  groups?: EnvGroup[] | undefined;
  /**
   * The release version to deploy, overriding the suggested patch bump.
   *
   * Rejected outright when it does not sort ABOVE the clone's current version
   * -- see app-version.ts. Absent means the automatic bump: minor for new features, else patch.
   */
  appVersion?: string | undefined;
  /** Deploy the clone's current version unchanged: no write, no commit, no push. */
  noVersionBump?: boolean | undefined;
  /** `--create-database`; see InstallOptions.createDatabase. */
  createDatabase?: boolean | undefined;
  /** `--skip-renewal`; see InstallOptions.skipRenewal. */
  skipRenewal?: boolean | undefined;
  /** `--skip-update-runner`: do not install or refresh the host update runner. */
  skipUpdateRunner?: boolean | undefined;
  /** `--no-host-lock`: do not take the host-wide deploy lock. */
  noHostLock?: boolean | undefined;
  /** `--lock-timeout <minutes>`: how long to wait for the host lock. Default 60. */
  lockTimeoutMinutes?: number | undefined;
  /** Test seam for the `update-runner` step (isRoot, runCommand, hasSystemctl, ...). */
  runnerEnsure?: Partial<EnsureRunnerOptions> | undefined;
  /** `--skip-oauth-check`: no post-deploy OAuth smoke. */
  skipOAuthCheck?: boolean | undefined;
  /**
   * Opt in to a maintenance window for the risky part of this update (issue
   * #648): `MAINTENANCE_MODE=true` from immediately before `build` until
   * right after `restart`, so real traffic sees a controlled 503 rather than
   * whatever the stop/migrate/restart window looks like underneath. Off by
   * default -- it costs two extra `api` container recreates, and a failure
   * before the off-step runs leaves the deployment in maintenance mode (see
   * this file's own "no automatic rollback" stance).
   */
  maintenance?: boolean | undefined;
  /** The HTTP client for the health/OAuth smoke. Test seam. */
  fetch?: FetchLike | undefined;
  /** How long `database-role` waits for the api after moving the login (default 120s). Test seam. */
  healthWaitMs?: number | undefined;
  /** Replaces the terminal yes/no question for the consent gates. Test seam. */
  ask?: ((question: string) => Promise<boolean>) | undefined;
}

interface UpdateContext extends StepContext {
  /** Set once the stack's external networks are known to exist. */
  networksEnsured?: boolean | undefined;
  options: UpdateOptions;
  runCommand: typeof defaultRunCommand;
  journal: Journal;
  state: DeployState;
  target?: RepoTarget | undefined;
  /** The last revision that deployed successfully (never merely the checkout's previous HEAD); see `fetch`. */
  previousSha?: string | undefined;
  commitSha?: string | undefined;
  env?: Map<string, string> | undefined;
  /** Set when the remote has not moved, so the rest of the pipeline stands down. */
  unchanged?: boolean | undefined;
  /** The application login `database-role` provisioned or rotated, for `--show-credentials`. */
  appCredentials?: { user: string; password: string } | undefined;
  /** The result of the `version` step, read by `publish-version`. */
  version?: VersionStepResult | undefined;
  /** Resolved by `publish` when it runs; recorded in the state afterwards. */
  proxyRuntime?: ResolvedProxyRuntime | undefined;
  /** Collected once, on first use; see `hostFactsOf`. */
  hostFacts?: HostFacts | undefined;
}

/**
 * The groups this run acts under: the flag, else what install recorded --
 * NEVER read from the `.env`, for the reason `state.groups` gives -- plus the
 * always-on ones (`effectiveGroups`, #567). They decide both which new keys
 * count as drift and which compose files make up the stack (compose-files.ts).
 *
 * The always-on union is what upgrades a deployment recorded without
 * `observability`: its GREPTIME_* / OTEL_* keys become drift and its compose
 * file list gains the telemetry files, on this update.
 */
function groupsOf(context: Pick<UpdateContext, 'options' | 'state'>): readonly EnvGroup[] {
  return effectiveGroups(context.options.groups ?? context.state.groups);
}

/** Collected ONCE per run and reused; see install.ts's `hostFactsOf`. */
async function hostFactsOf(context: UpdateContext): Promise<HostFacts> {
  context.hostFacts ??= await collectHostFacts({ runCommand: context.runCommand });
  return context.hostFacts;
}

/** The proxy mode/container this run knows: resolved now, else as recorded. */
function currentRuntime(context: UpdateContext): {
  mode: 'container' | 'host' | undefined;
  container: string | undefined;
} {
  return context.proxyRuntime === undefined
    ? { mode: context.state.proxyMode, container: context.state.proxyContainer }
    : { mode: context.proxyRuntime.mode, container: context.proxyRuntime.container };
}

/**
 * The info.json input for this run, as known at `at`. One builder for the
 * health-gate write and the end-of-run rewrite; see install.ts's
 * `installDeployInfo` for why.
 */
function updateDeployInfo(context: UpdateContext, at: string): DeployInfoInput {
  const state = context.state;
  const ref = context.target?.ref ?? state.ref;
  const runtime = currentRuntime(context);
  // A run with nothing to deploy skips the version step: the server still runs
  // what it ran, so its version and commit are carried over, not blanked.
  const running =
    context.unchanged === true ? deployedReleaseVersion(context.options.deployRoot, state) : undefined;
  const version = context.version?.version ?? running;
  const commitSha = running === undefined ? context.commitSha : state.commitSha;
  return {
    name: basename(context.options.deployRoot),
    ...(version === undefined ? {} : { version }),
    ...(commitSha === undefined ? {} : { commitSha }),
    ...(ref === undefined ? {} : { ref }),
    installedAt: state.installedAt,
    updatedAt: at,
    cliVersion: cliVersion(),
    ...(state.domain === undefined ? {} : { domain: state.domain }),
    // What THIS run has finished so far -- not the resume set, which is what
    // a PREVIOUS run finished.
    completed: [...(context.progress ?? [])],
    lastCommand: 'update',
    bindPort: state.bindPort,
    proxy: proxyInfoOf(
      state.domain === undefined
        ? undefined
        : {
            domain: state.domain,
            bindPort: state.bindPort,
            mode: runtime.mode ?? null,
            container: runtime.container ?? null,
            // Until the end-of-run rewrite, what the last successful run read.
            certificateExpiresAt:
              state.proxy?.domain === state.domain ? state.proxy.certificateExpiresAt : null,
          },
    ),
    ...(context.hostFacts === undefined ? {} : { host: context.hostFacts }),
    // Success-only: THIS run is not in it until it has succeeded.
    history: state.history ?? [],
  };
}

/** Certificates are renewed within this window, not on every deploy. */

function envFilePath(deployRoot: string): string {
  return join(composeCwd(deployRoot), '.env');
}

/** The environment this update acts on: the drift step's, else the file on disk (a resumed run). */
function environmentOfUpdate(context: UpdateContext): Map<string, string> | undefined {
  if (context.env !== undefined) return context.env;
  const path = envFilePath(context.options.deployRoot);
  return existsSync(path) ? parseEnvFile(readFileSync(path, 'utf8')) : undefined;
}

/**
 * Free host ports for the published-port keys an update is ADDING to `.env`
 * (#1027), as a map of key to value; empty when none applies.
 *
 * Only `added` keys are candidates, so a value already in the file is never
 * moved, and an `--answers` value counts as one. Docker is asked only when a
 * candidate exists; when it cannot be asked the search is probe-only.
 */
async function freePortsForNewKeys(
  context: UpdateContext,
  specs: readonly EnvVarSpec[],
  added: readonly EnvVarSpec[],
  current: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const picked = new Map<string, string>();
  if (added.length === 0) return picked;

  const files = readComposeFileTexts(context.options.deployRoot, groupsOf(context));
  const decisions = await planPortValues({
    files,
    eligible: new Set(added.map((spec) => spec.key)),
    given: new Map([...current, ...(context.options.answers ?? [])]),
    defaults: new Map(specs.map((spec) => [spec.key, spec.defaultValue])),
    taken: [context.state.bindPort],
    containers: foreignContainers(await listComposeContainers(context.runCommand), composeProjectFor(context.state)),
    probe: context.options.portFree,
  });

  for (const decision of decisions) {
    picked.set(decision.variable, String(decision.port));
    if (decision.message !== undefined) {
      context.journal.line(`Picked a free host port: ${decision.message}`);
      context.hooks?.onProgress?.(`Picked a free host port: ${decision.message}`);
    }
  }
  return picked;
}

async function compose(
  context: UpdateContext,
  extra: readonly string[],
  options?: { timeoutMs?: number; allowExitCodes?: readonly number[] },
): Promise<CommandResult> {
  // See `ensureBindSources` in install.ts: Docker creates a missing bind
  // source as root:root the moment it instantiates the service, and `compose
  // run` does that as thoroughly as `up`.
  mkdirSync(join(context.options.deployRoot, 'deploy-info'), { recursive: true });
  ensureSpool(spoolPaths(context.options.deployRoot));
  // A network deleted since install (a `docker network prune`) fails `up`
  // with a message about compose, not about the network. See install.ts.
  await ensureStackNetworks(context, extra, groupsOf(context));

  const argv = composeArgv(extra, composeProjectFor(context.state), groupsOf(context), composeCwd(context.options.deployRoot));
  let result: CommandResult;
  try {
    result = await context.runCommand(argv, {
      cwd: composeCwd(context.options.deployRoot),
      timeoutMs: options?.timeoutMs ?? 30 * 60_000,
      ...(options?.allowExitCodes === undefined ? {} : { allowExitCodes: options.allowExitCodes }),
      redact: context.journal.redact,
      ...(context.hooks?.onLog === undefined
        ? {}
        : { onLine: (line: string) => context.hooks?.onLog?.(line) }),
    });
  } catch (error) {
    // A compose "required variable ... is missing a value" says nothing about
    // WHY; see compose-hints.ts. The compose output is kept above the hint.
    throw explainComposeFailure(error, envFilePath(context.options.deployRoot));
  }
  context.journal.command(result);
  return result;
}

/**
 * Recreates the app's nginx, and only it.
 *
 * `--force-recreate` because nothing in the compose MODEL changes when a
 * bind-mounted file's content does, so a plain `up -d` leaves the container
 * alone; `--no-deps` so api and web are not recreated along with it.
 */
const RECREATE_NGINX = ['up', '-d', '--no-deps', '--force-recreate', 'nginx'] as const;

/**
 * Recreates the api container, and only it: `--no-deps` so nginx/web are not
 * recreated along with it, and `--force-recreate` because nothing in the
 * compose MODEL changes when `.env`'s content does, so a plain `up -d` would
 * leave the container alone. Used to force a maintenance-mode toggle into
 * effect immediately -- see `enableMaintenanceMode`/`disableMaintenanceMode`
 * below (#648).
 */
const RECREATE_API = ['up', '-d', '--no-deps', '--force-recreate', 'api'] as const;

/**
 * Forces `MAINTENANCE_MODE=true` into the deployment's `.env` and recreates
 * `api` so it takes effect immediately -- `MAINTENANCE_MODE` is read from
 * `process.env`, which an already-running container does not re-read
 * (`docs/specs/maintenance-mode.md` §2.3). The environment layer is the only
 * one the CLI can use at all: it holds no admin session to call
 * `PUT /api/admin/maintenance` with, and the doc names this layer exactly
 * this kind of break-glass.
 *
 * ⚠ CALLED BEFORE `build`, NOT BEFORE `migrate`'s OWN `stop api`. Setting it
 * any later would leave the live, pre-update api answering real traffic for
 * the whole build -- several minutes a real user could hit mid-migration-prep
 * for nothing this step could have prevented.
 *
 * Never fails the update: a protective measure that could not be applied is
 * a loud warning, not a reason to abandon an otherwise-working release. See
 * `scheduleRenewal`'s identical stance.
 */
async function enableMaintenanceMode(context: UpdateContext): Promise<void> {
  const envPath = envFilePath(context.options.deployRoot);
  const templatePath = join(composeCwd(context.options.deployRoot), '.env.example');
  if (!existsSync(envPath) || !existsSync(templatePath)) {
    context.journal.line('No environment file yet; maintenance mode was not set.');
    return;
  }

  const specs = parseEnvExample(readFileSync(templatePath, 'utf8'));
  const values = readEnvFile(envPath);
  values.set('MAINTENANCE_MODE', 'true');
  writeEnvFile(envPath, values, specs);

  try {
    await compose(context, [...RECREATE_API], { timeoutMs: 5 * 60_000 });
    context.journal.line('Maintenance mode is on: real traffic sees a 503 until it is turned off.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    context.journal.line(`warning: could not restart api into maintenance mode: ${message}`);
    context.hooks?.onProgress?.(
      `warning: maintenance mode may not be in effect (${message})`,
    );
  }
}

/**
 * Clears the environment override this run set, and recreates `api` so real
 * requests reach it again.
 *
 * ⚠ DELETES THE KEY. NEVER WRITES `false`. The environment layer resolves
 * ahead of the persisted one (§2.1 of the maintenance-mode spec): writing
 * `false` here would silently force shut a window an admin opened through
 * `/admin/settings/maintenance` for reasons of their own, the moment this
 * update happened to run concurrently with it. Deleting the key returns
 * resolution to whatever that other layer already says, which is correct
 * whether or not it was ever touched.
 *
 * ⚠ RUNS BEFORE `health`/`verify`, NOT AFTER. Those read `/api/health/ready`,
 * which a maintenance window deliberately drains to `503` (§2.6/§2.7) --
 * running them first would make every maintenance update time out waiting
 * for a readiness that is never coming while the window stays open.
 *
 * Unlike `enableMaintenanceMode`, this is allowed to throw: if the recreate
 * does not actually take, the very next step (`health`) would time out
 * waiting on a still-drained `/ready` anyway, for the real reason, not an
 * invented one -- so there is nothing this needs to swallow.
 */
async function disableMaintenanceMode(context: UpdateContext): Promise<void> {
  const envPath = envFilePath(context.options.deployRoot);
  const templatePath = join(composeCwd(context.options.deployRoot), '.env.example');
  if (!existsSync(envPath) || !existsSync(templatePath)) return;

  const specs = parseEnvExample(readFileSync(templatePath, 'utf8'));
  const values = readEnvFile(envPath);
  if (!values.has('MAINTENANCE_MODE')) return;

  values.delete('MAINTENANCE_MODE');
  writeEnvFile(envPath, values, specs);
  await compose(context, [...RECREATE_API], { timeoutMs: 5 * 60_000 });
  context.journal.line('Maintenance mode is off.');
}

/** What the container reads; see edge-config.ts. */
async function readRunningEdgeConfig(context: UpdateContext): Promise<RunningRead> {
  try {
    // Exit 1 is sha256sum's "some file could not be read" -- the hashes it
    // DID print are still worth having, and a missing one counts as drift.
    const result = await compose(
      context,
      ['exec', '-T', 'nginx', 'sha256sum', ...edgeConfigFiles().map((file) => file.container)],
      { timeoutMs: 60_000, allowExitCodes: [1] },
    );
    return {
      hashes: parseSha256sum(result.stdout),
      ...(result.exitCode === 0
        ? {}
        : { error: `exit ${result.exitCode}: ${result.stderr.trim() || 'no output'}` }),
    };
  } catch (error) {
    // nginx not running at all, or docker refusing the exec: nothing to
    // compare, which `reconcileEdgeConfig` treats as drift.
    return {
      hashes: new Map(),
      error: error instanceof Error ? error.message.split('\n')[0] : String(error),
    };
  }
}

/**
 * Records, or clears, `--allow-superuser` in the state (#980): `kept` is the
 * privileged login kept in this run, if any; otherwise a previous record
 * survives only while `.env` still holds that login.
 */
function recordSuperuser(context: UpdateContext, kept: string | undefined, currentUser: string | undefined): void {
  const record = superuserRecord(kept, context.state, currentUser);
  if (
    record.allowSuperuser === context.state.allowSuperuser &&
    record.allowSuperuserLogin === context.state.allowSuperuserLogin
  ) {
    return;
  }
  context.state = { ...context.state, ...record };
  writeState(context.state);
}

/** Whether the flags ask for database-role work even when the revision has not moved. */
function wantsRoleWork(options: UpdateOptions): boolean {
  return (
    options.provisionAppRole === true ||
    options.rotateAppPassword === true ||
    options.allowSuperuser === true ||
    options.adminUser !== undefined ||
    options.appDbUser !== undefined
  );
}

/** Every step after `fetch` stands down when the remote has not moved. */
/**
 * Where this deployment's vhost lives.
 *
 * Prefers the recorded value. The fallback reproduces the old derivation only
 * for records written before the field existed -- it is a compatibility path,
 * not the answer.
 */
function proxyRootFor(context: UpdateContext): string {
  return (
    context.state.proxyRoot ?? join(context.options.deployRoot, '..', '..', 'proxy')
  );
}

/**
 * The proxy runtime this update acts under, resolved once and reused.
 *
 * Flags, then the record install left, then detection -- never a fresh guess
 * that could disagree with how install published this deployment.
 */
async function proxyRuntimeOf(context: UpdateContext): Promise<ResolvedProxyRuntime> {
  if (context.proxyRuntime !== undefined) return context.proxyRuntime;

  const runtime = await resolveRecordedProxyRuntime({
    proxyRoot: proxyRootFor(context),
    flags: { mode: context.options.proxyMode, container: context.options.proxyContainer },
    recorded: context.state,
    runCommand: context.runCommand,
  });
  context.proxyRuntime = runtime;
  context.journal.line(describeProxyRuntime(runtime));
  return runtime;
}

function skipWhenUnchanged(context: UpdateContext): string | undefined {
  return context.unchanged === true ? 'already up to date' : undefined;
}

export function buildUpdateSteps(): DeployStep<UpdateContext>[] {
  return [
    {
      id: 'preflight',
      title: 'Check the essentials',
      async run(context) {
        // The version first: it is the one answer a person typed, and nothing
        // below is worth waiting for when it cannot be used (#1260).
        if (context.options.appVersion !== undefined && context.options.noVersionBump !== true) {
          await assertRequestedVersion({
            deployRoot: context.options.deployRoot,
            state: context.state,
            ref: context.options.ref,
            requested: context.options.appVersion,
            rebuildAnyway: context.options.force === true || context.options.noCache === true,
            runCommand: context.runCommand,
          });
        }

        // A LIGHT preflight, not the full doctor. DNS and certificate checks
        // are install-time concerns; a site that is already serving does not
        // need them re-litigated on every update.
        const appCheckIds = new Set(listRegisteredDeployChecks().map((check) => check.id));
        const wanted = new Set([
          'docker-installed',
          'docker-daemon',
          'docker-compose-v2',
          'git-installed',
          'disk-space',
          // The run's compose project must be the one whose containers hold
          // the bind port; otherwise `up -d` starts a second stack (#1020).
          'bind-port-owner',
          // Every OTHER host port the stack publishes (greptimedb's 14003, #1024).
          'stack-ports-free',
        ]);

        // `fetch` talks to the recorded repository, so whether git can still
        // read it is an essential too -- but only as the REQUIRED subset of
        // the source checks: gh is advice everywhere except an HTTPS GitHub
        // URL git cannot read (#390).
        const repoUrl = normaliseRepoUrl(context.state.repoUrl);
        const gitCredentialed = await gitCredentialStateFor(repoUrl, context.runCommand);

        const checkContext: CheckContext = {
          runCommand: context.runCommand,
          deployRoot: context.options.deployRoot,
          bindPort: context.state.bindPort,
          composeProject: composeProjectFor(context.state),
          // The files `up -d` will use, which `stack-ports-free` renders.
          groups: groupsOf(context),
          // `fetch` and `environment-drift` still change the files and the `.env`
          // (the drift step generates a key a new revision requires, which a
          // checkout moved by a failed run would otherwise fail to render
          // without): a stack that cannot be rendered YET is judged by the
          // `stack-ports` step, with the final ones, before anything is touched.
          environmentPending: true,
          // From the record, not reconstructed. Deriving it as
          // `<deployRoot>/../../proxy` silently ignored a non-default
          // --proxy-root given at install time, and wrote the vhost somewhere
          // the proxy does not read.
          proxyRoot: proxyRootFor(context),
          // Resolved here only when this update may touch the proxy; the
          // checks above do not read it today, but a check promoted by the
          // runtime must see the same one `publish` will use.
          ...(context.options.skipProxy === true || context.state.domain === undefined
            ? {}
            : { proxyRuntime: await proxyRuntimeOf(context) }),
          repoUrl,
          ...(gitCredentialed === undefined ? {} : { gitCredentialed }),
          ...(context.options.skipProxy === true ? { skipProxy: true } : {}),
        };

        const results = await runChecks(
          allChecks().filter(
            (check) =>
              wanted.has(check.id) ||
              (SOURCE_CHECK_IDS.has(check.id) && severityOf(check, checkContext) === 'required') ||
              // An app check (registerDeployCheck) that is required blocks an update too.
              (appCheckIds.has(check.id) && severityOf(check, checkContext) === 'required'),
          ),
          checkContext,
        );

        for (const result of results) {
          context.journal.line(`${result.status} ${result.id}: ${result.detail}`);
          // A warning does not stop the run, so say it where the operator is
          // looking (`bind-port-owner`: a stopped leftover beside the live stack).
          if (result.status === 'warn') {
            context.hooks?.onProgress?.(`warning: ${result.id}: ${result.detail}${result.remedy === undefined ? '' : ` (${result.remedy})`}`);
          }
        }

        if (!checksPassed(results)) {
          throw new PreconditionError(
            results
              .filter((result) => result.status === 'fail')
              // The remedy rides along, as install's preflight does: a failure
              // whose fix is in a place the operator cannot see is no help
              // (`bind-port-owner` names the state file and the command).
              .map((result) => `${result.id}: ${result.detail}${result.remedy === undefined ? '' : `\n    ${result.remedy}`}`)
              .join('\n'),
          );
        }
      },
    },
    {
      id: 'fetch',
      title: 'Look for a new revision',
      async run(context) {
        const target = await resolveRepoTarget({
          cwd: context.options.cwd ?? process.cwd(),
          runCommand: context.runCommand,
          state: context.state,
          ...(context.options.ref === undefined ? {} : { refFlag: context.options.ref }),
        });

        const checkout = await ensureCheckout(target, {
          deployRoot: context.options.deployRoot,
          runCommand: context.runCommand,
          ...(context.hooks === undefined ? {} : { hooks: context.hooks }),
          ...(context.options.force === undefined ? {} : { force: context.options.force }),
        });

        context.target = target;
        context.commitSha = checkout.sha;

        // ⚠ "UNCHANGED" IS NOT "THE CHECKOUT DID NOT MOVE". This step moves the
        // checkout BEFORE build, migrate and restart, while the recorded state
        // only advances when the whole run succeeds. After a failed run the
        // checkout therefore already sits on the new revision, and the next
        // plain `update` used to find "nothing to do" -- skipping the drift
        // heal, the build, the migration and the maintenance-off -- and exit 0.
        // The deployment is up to date only when the checkout is ALSO still at
        // the last revision that deployed successfully (`deployedHead`).
        const deployedHead = context.state.deployedHead;
        const moved = checkout.changed;
        const rebuildAnyway = context.options.force === true || context.options.noCache === true;

        // What this run replaces: the last GOOD revision. For a state file from
        // before the marker, the checkout's previous HEAD is the best evidence
        // there is -- and is recorded below as the marker, so that a failure of
        // THIS run no longer poisons the next one.
        const lastGood =
          deployedHead !== undefined && deployedHead !== ''
            ? deployedHead
            : checkout.previousSha;
        context.previousSha = lastGood;

        if (!rebuildAnyway && isAlreadyDeployed(checkout, deployedHead)) {
          // Several minutes of build and a restart for a no-op is exactly the
          // friction that stops people updating often.
          context.unchanged = true;
          context.journal.line(`Already at ${checkout.sha}; nothing to do.`);
          return;
        }

        if (!moved && !rebuildAnyway) {
          context.journal.line(
            `The checkout is at ${checkout.sha}, but the last successful deploy was ${deployedHead ?? 'unknown'}: ` +
              `an earlier update did not finish. Running the full update.`,
          );
        }
        context.journal.line(`${lastGood ?? 'unknown'} -> ${checkout.sha} (${target.ref})`);

        // Recorded BEFORE anything is mutated, so a failed update still leaves
        // behind what it was replacing.
        writeState({
          ...context.state,
          previousSha: lastGood,
          // Seeds the marker for a state file that predates it, but only when
          // the checkout genuinely moved: with no move there is no evidence the
          // old HEAD ever deployed, and an invented marker would make a failed
          // forced rebuild look finished.
          ...(deployedHead === undefined && lastGood !== undefined && lastGood !== checkout.sha
            ? { deployedHead: lastGood }
            : {}),
          lastDeployedAt: new Date().toISOString(),
        } as DeployState);
      },
    },
    {
      id: 'environment-drift',
      title: 'Check for new environment variables',
      skip: skipWhenUnchanged,
      async run(context) {
        const templatePath = join(composeCwd(context.options.deployRoot), '.env.example');
        const path = envFilePath(context.options.deployRoot);

        if (!existsSync(templatePath) || !existsSync(path)) return;

        const specs = parseEnvExample(readFileSync(templatePath, 'utf8'));
        const current = parseEnvFile(readFileSync(path, 'utf8'));

        // ⚠ HEAL A DEPLOYMENT THAT PREDATES THE MARKER, or the fix only ever
        // reaches fresh installs and every deployment in the field keeps
        // mounting an empty deploy-info directory for ever. Writing it is
        // inert: nothing derives container identity from it, unlike
        // COMPOSE_PROJECT_NAME -- see install.ts's environment step for why
        // that one is deliberately never written.
        //
        // Done BEFORE the drift diff below, so a value this CLI supplies is
        // never mistaken for a variable the operator has to answer.
        if (current.get('DEPLOY_ROOT') !== context.options.deployRoot) {
          current.set('DEPLOY_ROOT', context.options.deployRoot);
          writeEnvFile(path, current, specs);
          context.journal.line(`Recorded DEPLOY_ROOT=${context.options.deployRoot}`);
        }

        const { missing, unknown } = diffEnv(specs, current);

        if (unknown.length > 0) {
          // Carried through, never dropped: it may be a fork's own variable.
          context.journal.line(`Keeping ${unknown.length} variable(s) not in the template`);
        }

        const groups = groupsOf(context);

        // ⚠ A PLACEHOLDER IS NOT A VALUE for a key the CLI generates itself
        // (#567). A deployment whose `.env` still carries `change-me-*` for a
        // GreptimeDB password -- or an empty one -- gets a generated value
        // here, without a question. A real value is never touched.
        const placeholders = specs.filter((spec) => {
          const metadata = metadataFor(spec.key);
          return (
            metadata.autoGenerate === true &&
            current.has(spec.key) &&
            (metadata.group === undefined || groups.includes(metadata.group)) &&
            needsAutoGenerate(current.get(spec.key), spec.defaultValue)
          );
        });

        if (missing.length === 0 && placeholders.length === 0) return;

        // "In the template and not in the file" is NOT the same question as
        // "what did this revision add?". A key is permanently absent for three
        // unrelated reasons - a declined optional, a `never` key, and an
        // opt-in feature group the deployment never enabled - and none of them
        // is drift. `genuinelyNewKeys` applies all three; filtering on
        // `essential || secret` alone re-asked the ENTIRE wizard, database
        // connection included, on an update whose template had not changed.
        //
        // The feature-group class is the one that looks handled and is not:
        // those keys are NOT commented out, so `spec.optional` misses them.
        // Enabled groups come from the flag, else from what install recorded -
        // NEVER from reading the `.env`, for the reason `state.groups` gives.
        //
        // The always-on `observability` group (#567) is the upgrade path: a
        // deployment recorded without it has none of its keys, and they count
        // as genuinely new here -- GREPTIME_*_PASSWORD generated, the rest
        // their template defaults.
        const added = genuinelyNewKeys(missing, { groups });

        if (added.length === 0 && placeholders.length === 0) {
          context.journal.line(
            `Template has ${missing.length} variable(s) this deployment does not use; nothing new.`,
          );
          return;
        }

        const isAuto = (spec: EnvVarSpec): boolean => {
          const metadata = metadataFor(spec.key);
          return metadata.autoGenerate === true && metadata.generate !== undefined;
        };

        // Keys the CLI generates itself need no answer, no domain and no
        // wizard (#567): an interactive update must not stop to ask about a
        // password nobody has to know, and a deployment published without a
        // domain must still be able to take them.
        const generated = [...added.filter(isAuto), ...placeholders];
        const rest = added.filter((spec) => !isAuto(spec));

        // An `allowBlank` key does not NEED an answer: blank is a legitimate
        // value for it, which is exactly what its template default gives. The
        // PostgreSQL monitor login (#598) is the case: an upgrade must not stop
        // to ask for an optional hardening, nor refuse a deployment recorded
        // without a domain, when blank means "reuse the API's login". It is
        // still asked when the wizard runs for some other key.
        const needsAnswer = rest.filter((spec) => {
          const metadata = metadataFor(spec.key);
          if (metadata.allowBlank === true) return false;
          return metadata.essential === true || metadata.secret === true;
        });

        if (added.length > 0) {
          context.journal.line(
            `This revision adds ${added.length} variable(s); ${needsAnswer.length} need a value.`,
          );
        }

        // #1027: a key that is a published host port and is being ADDED (telemetry
        // ports on a deployment from before they existed) gets a port that is
        // free on this host instead of the template default, which another app
        // on the server may hold. Only a missing key: a value already in `.env`,
        // or one the operator supplied, is never moved -- `stack-ports-free`
        // reports a clash on it, with the fix.
        const ports = await freePortsForNewKeys(context, specs, added, current);

        const merged = new Map(current);
        for (const spec of generated) {
          // A value from --answers is an operator's choice, kept like one.
          const supplied = context.options.answers?.get(spec.key);
          const kind = metadataFor(spec.key).generate as NonNullable<EnvVarMetadata['generate']>;
          merged.set(
            spec.key,
            needsAutoGenerate(supplied, spec.defaultValue) ? generateValue(kind) : (supplied as string),
          );
        }
        if (generated.length > 0) {
          // Names only. The values are secrets and never reach the journal.
          context.journal.line(
            `Generated ${generated.length} value(s): ${generated.map((spec) => spec.key).join(', ')}`,
          );
        }

        if (needsAnswer.length === 0) {
          // Everything new has a usable default; add them and say so.
          for (const spec of rest) {
            merged.set(spec.key, spec.defaultValue);
          }
          for (const [key, value] of ports) merged.set(key, value);
          // The WRITER still gets the full template spec list, so section
          // banners and key order survive. Only the question list narrows.
          writeEnvFile(path, merged, specs);
          context.env = merged;
          return;
        }

        const domain = context.state.domain;
        if (domain === undefined) {
          throw new UsageError(
            'This revision needs new environment values, but no domain is recorded for this deployment. Re-run install, or set them by hand.',
          );
        }

        const { values } = await runEnvWizard({
          // ONLY the new keys. Handing over the full list is the other half of
          // the same defect: even a genuine one-variable revision re-asked
          // everything.
          specs: rest,
          domain,
          groups,
          // The generated values last, so an --answers placeholder cannot
          // put back what was just replaced.
          existing:
            context.options.answers === undefined
              ? new Map([...merged, ...ports])
              : new Map([
                  ...current,
                  ...ports,
                  ...context.options.answers,
                  ...generated.map((spec) => [spec.key, merged.get(spec.key) as string] as const),
                ]),
          ...(context.options.nonInteractive === undefined
            ? {}
            : { nonInteractive: context.options.nonInteractive }),
          ...(context.options.promptContext === undefined
            ? {}
            : { ctx: context.options.promptContext }),
        });

        writeEnvFile(path, values, specs);
        context.env = values;
      },
    },
    {
      // ⚠ BEFORE THE FIRST STEP THAT CAN TOUCH A CONTAINER (`database-role` may
      // recreate the api). The preflight judged the OLD checkout and `.env`;
      // `fetch` and `environment-drift` have just changed both, and a port the new
      // revision publishes is only visible now. See stack-ports-gate.ts (#1024).
      id: STACK_PORTS_STEP_ID,
      title: 'Check the ports the stack publishes',
      skip: skipWhenUnchanged,
      async run(context) {
        await assertStackPortsFree({
          context: {
            runCommand: context.runCommand,
            deployRoot: context.options.deployRoot,
            bindPort: context.state.bindPort,
            composeProject: composeProjectFor(context.state),
            groups: groupsOf(context),
            proxyRoot: proxyRootFor(context),
            ...(context.options.portFree === undefined ? {} : { portFree: context.options.portFree }),
          },
          line: (text) => context.journal.line(text),
          warn: (text) => context.hooks?.onProgress?.(text),
        });
      },
    },
    {
      id: 'database-role',
      title: 'Check the database role',
      // ⚠ NOT `skipWhenUnchanged`, but not unconditional either. A cron'd
      // `update` that finds nothing new must stay cheap and quiet, so on an
      // unchanged revision this runs only when the operator asked for role work
      // -- which is also the only way an unchanged deployment ever gets
      // migrated off a superuser login. A moved revision always checks.
      skip: (context) => {
        if (context.unchanged === true && !wantsRoleWork(context.options)) {
          return `already up to date; pass --provision-app-role to check the database role anyway`;
        }
        return undefined;
      },
      async run(context) {
        // #980: a deployment whose POSTGRES_USER is a superuser runs with
        // row-level security inert. Offer the same migration install does --
        // provision, transfer ownership, rewrite .env, restart -- from the
        // login already in .env (it is the administrator), or --admin-user.
        const env = environmentOfUpdate(context);
        if (env === undefined) {
          context.journal.line('No environment file; nothing to check.');
          return;
        }
        const currentUser = env.get('POSTGRES_USER');
        const warn = (message: string): void => {
          context.journal.line(message);
          context.hooks?.onProgress?.(message);
        };

        // --skip-role-provisioning creates nothing, but a superuser login is
        // still worth the same warning every other path gives.
        if (context.options.skipRoleProvisioning === true) {
          const settings = databaseSettings(env);
          const probe = settings === undefined ? undefined : await readRoleAttributes(context.runCommand, settings);
          if (probe?.attributes !== undefined && (probe.attributes.superuser || probe.attributes.bypassRls)) {
            warn(`warning: --skip-role-provisioning: ${superuserConsequence(currentUser ?? 'the database login')}`);
          } else {
            context.journal.line('--skip-role-provisioning: no role is created; database-role-ordinary verifies the one supplied');
          }
          return;
        }

        const admin = await resolveAdminLogin(context.options, {
          promptContext: context.options.promptContext,
          nonInteractive: context.options.nonInteractive,
        });
        if (admin !== undefined) {
          context.journal.addSecrets([{ key: 'DB_ADMIN_PASSWORD', value: admin.password }]);
        }

        // The file as it is now: put back if the server refuses the new password,
        // and the target of a revert if the API does not come up on it.
        const envPath = envFilePath(context.options.deployRoot);
        const templatePath = join(composeCwd(context.options.deployRoot), '.env.example');
        const specs = existsSync(templatePath) ? parseEnvExample(readFileSync(templatePath, 'utf8')) : [];
        const previousContents = existsSync(envPath) ? readFileSync(envPath, 'utf8') : undefined;
        const previousLogin = { user: currentUser, password: env.get('POSTGRES_PASSWORD') ?? '' };

        const role = await ensureApplicationRole({
          env,
          recordedEnv: env,
          runCommand: context.runCommand,
          onLine: (line) => context.journal.line(line),
          onSecrets: (secrets) => context.journal.addSecrets(secrets),
          // Atomic, 0600, over the file on disk (not the in-memory map, which a
          // drift step may have only half-built) and BEFORE the server's password
          // changes; put back byte for byte if that fails.
          store: {
            write: (credentials) => {
              const values = existsSync(envPath) ? readEnvFile(envPath) : new Map(env);
              values.set('POSTGRES_USER', credentials.user);
              values.set('POSTGRES_PASSWORD', credentials.password);
              writeEnvFile(envPath, values, specs);
            },
            restore: () => {
              if (previousContents !== undefined) writeEnvContents(envPath, previousContents);
            },
          },
          // An unattended update must not start failing on a deployment that
          // predates this: not consented, and anything wrong before the server
          // changed, is a loud warning; install is where it is a refusal.
          whenNotConsented: 'warn',
          ...roleOptionsFrom(context.options, admin),
        });
        context.journal.line(`Database role: ${role.outcome}: ${role.detail}`);

        if (role.outcome === 'superuser-allowed') {
          warn(`warning: --allow-superuser: ${superuserConsequence(currentUser ?? 'the database login')}`);
          recordSuperuser(context, currentUser, currentUser);
          return;
        }
        if (role.outcome === 'declined') {
          context.hooks?.onProgress?.(`warning: ${role.detail}`);
          return;
        }
        // An ordinary login (it already was one, or it is now) means any recorded
        // --allow-superuser no longer applies. Anything that could not tell leaves it.
        if (role.outcome !== 'unknown') recordSuperuser(context, undefined, undefined);
        if (role.credentials === undefined) return;

        const credentials = role.credentials;
        context.env = readEnvFile(envPath);
        context.appCredentials = credentials;
        context.hooks?.onProgress?.(
          `${role.outcome === 'rotated' ? 'Rotated' : 'Moved the deployment onto'} database role "${credentials.user}"; the generated password is saved to .env only.`,
        );

        // A moved revision restarts the stack further on, with this .env. An
        // unchanged one restarts nothing, so the api is recreated here and
        // proved up: it must not be left running on the old login or dead on the new.
        if (context.unchanged === true) {
          await compose(context, [...RECREATE_API], { timeoutMs: 5 * 60_000 });
          const probe = await waitForHealthy({
            runCommand: context.runCommand,
            deployRoot: context.options.deployRoot,
            bindPort: context.state.bindPort,
            composeProject: composeProjectFor(context.state),
            ...(context.options.healthWaitMs === undefined
              ? {}
              : { waitMs: context.options.healthWaitMs, intervalMs: Math.min(50, context.options.healthWaitMs) }),
            ...(context.hooks === undefined ? {} : { hooks: context.hooks }),
          });
          if (!probe.ok) {
            const why = `The API did not become ready on database role "${credentials.user}": ${probe.error ?? `HTTP ${probe.status ?? '?'}`}.`;
            // The previous login can be returned to only if it still opens the
            // database: the old administrator does; a rotated password does not.
            const settings = databaseSettings(env);
            const previousWorks =
              settings !== undefined &&
              previousContents !== undefined &&
              previousLogin.user !== undefined &&
              previousLogin.user !== credentials.user &&
              (await runPsql(context.runCommand, { ...settings, ...previousLogin, user: previousLogin.user }, 'postgres', 'select 1')).ok;
            if (previousWorks && previousContents !== undefined) {
              writeEnvContents(envPath, previousContents);
              context.env = parseEnvFile(previousContents);
              await compose(context, [...RECREATE_API], { timeoutMs: 5 * 60_000 }).catch(() => undefined);
              throw new Error(
                `${why} .env was put back to the previous login "${previousLogin.user}", which still works, and the api was restarted on it. ` +
                  `The role "${credentials.user}" exists and owns the database; check the API logs (pg_hba.conf from the container network is the usual cause) and re-run.`,
              );
            }
            throw new Error(
              `${why} .env now holds the login "${credentials.user}" with its NEW password` +
                (previousLogin.user === credentials.user
                  ? ' (the previous password no longer works)'
                  : ' (the previous login could not be used again)') +
                '. Check the API logs (pg_hba.conf from the container network is the usual cause); nothing else was changed.',
            );
          }
        }
      },
    },
    {
      id: 'ensure-database',
      title: 'Make sure the database exists',
      skip: skipWhenUnchanged,
      async run(context) {
        // #391: the same gate install uses. A database that vanished (a
        // restore gone wrong, a renamed POSTGRES_DB) is otherwise found by the
        // migration, with the api container already stopped. #396: the same
        // FUNCTION, too -- offer, create, re-verify -- so the two cannot drift.
        const env = context.env;
        if (env === undefined) {
          context.journal.line('No environment file; nothing to check.');
          return;
        }
        const result = await ensureDatabase({
          env,
          runCommand: context.runCommand,
          createDatabase: context.options.createDatabase,
          ...(context.options.allowSuperuser === true || superuserAllowedFor(context.state, env.get('POSTGRES_USER'))
            ? { allowSuperuser: true }
            : {}),
          ...consentOptions(context),
          envPath: envFilePath(context.options.deployRoot),
          onLine: (line) => context.journal.line(line),
        });
        context.journal.line(result.detail);
        if (result.outcome === 'created') context.hooks?.onProgress?.(result.detail);
      },
    },
    {
      id: 'version',
      title: 'Choose the release version',
      // ⚠ `skipWhenUnchanged` FIRST, and it is load-bearing. An update that
      // finds the remote has not moved rebuilds nothing -- so bumping the
      // version here would commit and push a release for code nobody changed,
      // then find the remote HAS moved next time and do it again: a bump
      // treadmill driven entirely by its own commits. A version belongs to a
      // deploy that actually deployed something.
      // ⚠ `skipWhenUnchanged` ONLY, and it is load-bearing. An update that
      // finds the remote has not moved rebuilds nothing -- so bumping here
      // would commit and push a release for code nobody changed, then find the
      // remote HAS moved next time and do it again: a bump treadmill driven
      // entirely by its own commits. `--no-version-bump` is handled INSIDE the
      // step instead, because it still stamps the current version.
      skip: skipWhenUnchanged,
      async run(context) {
        // ⚠ IMMEDIATELY BEFORE `build`, AND IT COMMITS. The checkout step
        // refuses a dirty tree, so leaving manifests dirty across a
        // four-minute build would wedge the NEXT update behind a refusal about
        // files the operator never touched. See version-step.ts's header.
        const result = await runVersionStep({
          checkoutPath: checkoutPathFor(context.options.deployRoot),
          deployedVersion: deployedReleaseVersion(context.options.deployRoot, context.state),
          deployedHead: context.state.deployedHead,
          ...(context.options.appVersion === undefined
            ? {}
            : { requested: context.options.appVersion }),
          ...(context.options.noVersionBump === undefined
            ? {}
            : { disabled: context.options.noVersionBump }),
          runCommand: context.runCommand,
        });

        context.version = result;
        context.journal.line(`Version: ${result.detail}`);

        // ⚠ The DEPLOYED COMMIT IS THE BUMP COMMIT. Recording the pre-bump one
        // leaves every server reporting itself a commit behind for ever,
        // rebuilding identical code and bumping again on every update. It is
        // also more accurate: the commit happens before `build`, so the images
        // really were built with HEAD here.
        if (result.commitSha !== undefined) context.commitSha = result.commitSha;

        // ⚠ STAMPED ON DISK, NOT JUST IN MEMORY. `context.env` is the wizard's
        // map and nothing writes it again after the `environment` step, so an
        // in-memory set alone would leave the running container on whatever
        // APP_VERSION the last deploy wrote. The disk write is what the build
        // and the api container actually read.
        const stamped = stampAppVersion(
          envFilePath(context.options.deployRoot),
          join(composeCwd(context.options.deployRoot), '.env.example'),
          result.version,
        );
        context.env?.set('APP_VERSION', result.version);
        if (!stamped) {
          context.journal.line('APP_VERSION was not stamped: no .env on disk yet.');
        }
      },
    },
    {
      id: 'maintenance-on',
      title: 'Enter maintenance mode',
      skip: (context) =>
        skipWhenUnchanged(context) ??
        (context.options.maintenance === true
          ? undefined
          : 'not requested; pass --maintenance to use it'),
      async run(context) {
        await enableMaintenanceMode(context);
      },
    },
    {
      id: 'build',
      title: 'Build images',
      skip: skipWhenUnchanged,
      async run(context) {
        await compose(context, [
          'build',
          ...(context.options.noCache === true ? ['--no-cache'] : []),
        ]);
      },
    },
    {
      id: 'migrate',
      title: 'Apply migrations',
      skip: skipWhenUnchanged,
      async run(context) {
        // The api container is stopped first so two instances cannot race the
        // same migration, and brought back if the migration fails - leaving a
        // working deployment down because a migration failed would turn a
        // failed update into an outage.
        await compose(context, ['stop', 'api'], { timeoutMs: 5 * 60_000 });

        try {
          await compose(
            context,
            ['run', '--rm', '--no-deps', 'api', 'npm', 'run', 'prisma:migrate'],
            { timeoutMs: 10 * 60_000 },
          );
        } catch (error) {
          await compose(context, ['start', 'api'], { timeoutMs: 5 * 60_000 }).catch(
            () => undefined,
          );
          throw error;
        }
      },
    },
    {
      id: 'seed',
      title: 'Refresh roles and permissions',
      skip: (context) =>
        skipWhenUnchanged(context) ??
        (context.options.skipSeed === true ? 'skipped with --skip-seed' : undefined),
      async run(context) {
        // Idempotent, and the only way new permissions reach an existing
        // deployment. See the header.
        await compose(
          context,
          ['run', '--rm', '--no-deps', 'api', 'npm', 'run', 'prisma:seed'],
          { timeoutMs: 10 * 60_000 },
        );
      },
    },
    {
      id: 'restart',
      title: 'Restart the stack',
      skip: skipWhenUnchanged,
      async run(context) {
        await compose(context, ['up', '-d']);
        // nginx caches the api container's address, and a rebuilt container
        // gets a new one, so a stale resolution outlives the update.
        //
        // ⚠ RECREATED, NOT RESTARTED. nginx.conf and csp.conf are
        // SINGLE-FILE bind mounts, and git replaces a file's inode rather than
        // editing it: `restart` keeps the old container and the old inode, so
        // a config change in the release never reached the running site.
        // Recreating re-binds the mounts as well as re-resolving the api.
        await compose(context, [...RECREATE_NGINX], { timeoutMs: 5 * 60_000 });
      },
    },
    {
      id: 'maintenance-off',
      title: 'Exit maintenance mode',
      // ⚠ NO GATE ON `--maintenance`, unlike `maintenance-on`. This also
      // self-heals a window a PREVIOUS run's `maintenance-on` set and never
      // got to clear (a failure in `build`/`migrate`/`seed` before this step
      // runs) -- the next update, flag or no flag, finds the leftover key and
      // clears it, rather than leaving the deployment stuck until someone
      // notices by hand.
      //
      // That holds because `skipWhenUnchanged` means "deployed AND unchanged":
      // after a failed run the checkout has moved but `deployedHead` has not,
      // so the retry is NOT unchanged and this step runs (see `fetch`). A
      // retry that is a genuine no-op has no window to clear, because the last
      // run finished.
      skip: skipWhenUnchanged,
      async run(context) {
        await disableMaintenanceMode(context);
      },
    },
    {
      id: 'edge-config',
      title: 'Check the nginx config is current',
      // ⚠ NO `skipWhenUnchanged`, and that is the point of this step. Every
      // other step after `fetch` stands down when the checkout has not
      // moved -- so a checkout updated BY HAND (a `git pull` over SSH, a
      // previous run that failed after `fetch`) would otherwise never get its
      // nginx config applied: each later run finds "nothing to do". This asks
      // the running container directly, which costs one `exec` when all is
      // well.
      //
      // AFTER `restart` so a changed run checks what the recreate just did,
      // and BEFORE `health` because the health probe goes through this nginx:
      // a stale edge config is the stack's problem, not the API's, and should
      // be named as such.
      async run(context) {
        const project = composeProjectFor(context.state);
        await reconcileEdgeConfig({
          checkoutPath: appCheckoutPath(context.options.deployRoot),
          readRunning: () => readRunningEdgeConfig(context),
          recreate: async () => {
            await compose(context, [...RECREATE_NGINX], { timeoutMs: 5 * 60_000 });
          },
          manualCommand:
            `cd ${composeCwd(context.options.deployRoot)} && ` +
            composeArgv([...RECREATE_NGINX], project, groupsOf(context), composeCwd(context.options.deployRoot)).join(' '),
          line: (text) => context.journal.line(text),
          notice: (text) => context.hooks?.onProgress?.(text),
        });
      },
    },
    {
      id: 'health',
      title: 'Wait for the API',
      skip: skipWhenUnchanged,
      async run(context) {
        const probe = await waitForHealthy({
          runCommand: context.runCommand,
          deployRoot: context.options.deployRoot,
          bindPort: context.state.bindPort,
          ...(composeProjectFor(context.state) === undefined
            ? {}
            : { composeProject: composeProjectFor(context.state) }),
          ...(context.hooks === undefined ? {} : { hooks: context.hooks }),
        });

        if (!probe.ok) {
          throw new Error(
            `The API did not become ready: ${probe.error ?? `HTTP ${probe.status ?? '?'}`}`,
          );
        }
      },
    },
    {
      id: 'deploy-info',
      title: 'Record what was deployed',
      async run(context) {
        // ⚠ IMMEDIATELY AFTER `health`, NOT AT THE END. If the API is
        // answering, the application demonstrably IS deployed and the About
        // page should say so. Written at the end, a failure in `publish` --
        // which runs between here and there -- would leave that page reporting
        // nothing at all about a deployment that is up and serving, which is
        // exactly when somebody is looking at it.
        //
        // ⚠ AND REWRITTEN AT THE END of a successful update (see `runUpdate`),
        // the only point at which this run's history entry and a freshly read
        // certificate expiry exist.
        await hostFactsOf(context);
        const result = writeDeployInfo(
          context.options.deployRoot,
          updateDeployInfo(context, new Date().toISOString()),
        );

        // ⚠ BOOKKEEPING, NOT THE DEPLOYMENT. By this point the stack is up and
        // answering; a file this CLI could not write is a warning, never a
        // failure that undoes a successful deploy.
        context.journal.line(
          result.written
            ? `Wrote ${result.path}`
            : `warning: could not write ${result.path}: ${result.error ?? 'unknown'}`,
        );
        if (!result.written) {
          context.hooks?.onProgress?.(`warning: deployment record not written (${result.error ?? 'unknown'})`);
        }
      },
    },
    {
      id: 'publish',
      title: 'Refresh the vhost and certificate',
      skip: (context) => {
        if (context.unchanged === true) return 'already up to date';
        if (context.options.skipProxy === true) return 'skipped with --skip-proxy';
        if (context.state.domain === undefined) return 'this deployment is not published';
        return undefined;
      },
      async run(context) {
        const runtime = await proxyRuntimeOf(context);

        const target: ProxyTarget = {
          domain: context.state.domain as string,
          bindPort: context.state.bindPort,
          // From the record, not reconstructed. Deriving it as
          // `<deployRoot>/../../proxy` silently ignored a non-default
          // --proxy-root given at install time, and wrote the vhost somewhere
          // the proxy does not read.
          proxyRoot: proxyRootFor(context),
        };

        const status = certificateStatus(target);
        if (!status.exists) {
          const email = context.env?.get('INITIAL_ADMIN_EMAIL') ?? '';
          if (email !== '') {
            await issueCertificate(target, {
              runCommand: context.runCommand,
              runtime,
              email,
              ...(context.hooks === undefined ? {} : { hooks: context.hooks }),
            });
          }
        }

        // Rewritten and re-validated so a change to the template reaches an
        // existing deployment; identical content is a no-op with no reload.
        //
        // ⚠ `maxBodyBytes` must be passed here exactly as install passes it.
        // Omitting it does not leave the existing value alone -- the vhost is
        // RE-RENDERED from scratch, so a missing option silently reverts
        // `client_max_body_size` to the 100m default and every upload larger
        // than that starts failing with a 413 after an unrelated update.
        await installVhost(target, {
          runCommand: context.runCommand,
          runtime,
          ...(context.hooks === undefined ? {} : { hooks: context.hooks }),
          ...(context.env?.get('MAX_FILE_SIZE') === undefined
            ? {}
            : { maxBodyBytes: Number(context.env.get('MAX_FILE_SIZE')) }),
        });
      },
    },
    {
      id: 'renewal',
      title: 'Schedule certificate renewal',
      skip: (context) => {
        if (context.unchanged === true) return 'already up to date';
        if (context.options.skipRenewal === true) return 'skipped with --skip-renewal';
        if (context.options.skipProxy === true) return 'skipped with --skip-proxy';
        if (context.state.domain === undefined) return 'this deployment is not published';
        return undefined;
      },
      async run(context) {
        const proxyRoot = proxyRootFor(context);
        const status = certificateStatus({
          domain: context.state.domain as string,
          bindPort: context.state.bindPort,
          proxyRoot,
        });
        if (!status.exists) {
          context.journal.line(`No certificate at ${status.path}; nothing to renew yet.`);
          return;
        }
        await scheduleRenewal(context, proxyRoot, await proxyRuntimeOf(context));
      },
    },
    {
      id: 'update-runner',
      title: 'Install the update runner',
      // Not skipped for an unchanged revision: the step refreshes the units so
      // a moved or upgraded CLI is recorded (#1240).
      async run(context) {
        const result = await ensureRunner({
          deployRoot: context.options.deployRoot,
          skip: context.options.skipUpdateRunner,
          hasSpoolSecret: (context.env?.get('UPDATE_RUNNER_SECRET') ?? '') !== '',
          ...(context.options.runCommand === undefined ? {} : { runCommand: context.options.runCommand }),
          ...context.options.runnerEnsure,
        });
        if (result.kind === 'skipped') return { skipped: result.reason };
        context.journal.line(`update runner installed (${result.how})${result.unitName === undefined ? '' : `: ${result.unitName}`}`);
        return undefined;
      },
    },
    {
      id: 'verify',
      title: 'Verify the deployment',
      skip: skipWhenUnchanged,
      async run(context) {
        const report = await collectHealth({
          runCommand: context.runCommand,
          deployRoot: context.options.deployRoot,
          bindPort: context.state.bindPort,
          ...(composeProjectFor(context.state) === undefined
            ? {}
            : { composeProject: composeProjectFor(context.state) }),
          ...(context.state.domain === undefined || context.options.skipProxy === true
            ? {}
            : { domain: context.state.domain }),
          ...(context.options.fetch === undefined ? {} : { fetch: context.options.fetch }),
          ...oauthSmokeTarget(context.options.skipOAuthCheck, context.env),
          groups: groupsOf(context),
        });

        if (!isHealthy(report)) {
          // See install.ts's equivalent comment (#640, #642): the external
          // HTTPS probe can fail because the proxy is serving a different
          // certificate than the one on disk, which `deploy certs` is the
          // command that actually diagnoses.
          const certHint =
            report.external !== undefined && !report.external.probe.ok
              ? ` If the domain shows a certificate/SSL error in a browser, run \`${cliName()} deploy certs --domain ${context.state.domain as string}\` to check whether the proxy needs reloading.`
              : '';
          throw new Error(
            `The stack restarted but is not healthy. Run \`${cliName()} deploy status\` for the detail.${certHint}`,
          );
        }

        reportOAuthSmoke(context, report.oauth);
      },
    },
    {
      id: 'publish-version',
      title: 'Publish the release version',
      // Keyed on what the `version` step actually did, so every reason it did
      // not bump -- unchanged remote, --no-version-bump, a version already
      // ahead -- lands here as one condition rather than three.
      skip: (context) =>
        context.version?.bumped === true ? undefined : 'no version was bumped',
      async run(context) {
        // ⚠ PUSH LAST, AFTER VERIFY -- not at the health gate. Pushing to a
        // shared repository is irreversible and externally visible: a version
        // not pushed is re-derived next run, while a version pushed for a
        // deploy that did not finish is a commit someone has to reason about.
        const result = await publishVersion({
          checkoutPath: checkoutPathFor(context.options.deployRoot),
          ref: context.target?.ref ?? context.state?.ref ?? 'main',
          result: context.version as VersionStepResult,
          runCommand: context.runCommand,
        });

        // ⚠ A FAILED PUSH IS A WARNING, NEVER A FAILURE. By this point the app
        // is built, migrated, started, answering and verified. The rollback
        // keeps the clone level with origin; the deployment keeps the version.
        context.journal.line(`Publish: ${result.detail}`);
        if (!result.pushed) context.hooks?.onProgress?.(`warning: ${result.detail}`);
      },
    },
  ];
}

export interface UpdateResult {
  changed: boolean;
  previousSha?: string | undefined;
  commitSha: string;
  journalPath: string;
  durationMs: number;
  /**
   * The application login `database-role` provisioned or rotated. Present ONLY
   * with `--show-credentials` (#980); otherwise it is in `.env` and nowhere else.
   */
  credentials?: { user: string; password: string } | undefined;
}

/**
 * The recorded state, or one rebuilt from the deployment itself.
 *
 * ⚠ An UNREADABLE state file is not an unrecorded deployment: the file is
 * there and this build cannot interpret it, which is a different problem
 * deserving a different message. `readState` throws in that case, and this
 * function deliberately does not catch it.
 */
async function resolveStateForUpdate(options: UpdateOptions): Promise<DeployState> {
  const recorded = readState(options.deployRoot);
  if (recorded !== undefined) return recorded;

  const evidence = describeEvidence(options.deployRoot);
  if (!evidence.isDeployment) {
    // Genuinely nothing here. Name which half is missing rather than asserting
    // a bare negative the operator cannot act on.
    const missing = [
      evidence.hasCheckout ? undefined : 'a checkout at repo/',
      evidence.hasEnv ? undefined : 'a readable environment file',
    ].filter((part): part is string => part !== undefined);

    throw new NotInstalledError(
      `No deployment found at ${options.deployRoot}: it is missing ${missing.join(' and ')}. ` +
        `Run \`${cliName()} deploy install\` first, or pass --root if it is somewhere else.`,
    );
  }

  // The clone's own origin is the only honest source for these; the CLI must
  // never name a repository of its own.
  const target = await resolveRepoTarget({
    ...(options.ref === undefined ? {} : { refFlag: options.ref }),
    cwd: join(options.deployRoot, 'repo'),
    runCommand: options.runCommand ?? defaultRunCommand,
  });

  return adoptDeployment({
    deployRoot: options.deployRoot,
    repoUrl: target.url,
    ref: target.ref,
    // Left empty on purpose: the `fetch` step resolves the real HEAD, and a
    // guess here would be recorded as the deployed commit.
    commitSha: '',
    fallbackBindPort: DEFAULT_ADOPTED_BIND_PORT,
  });
}

/** Only used when an adopted `.env` names no APP_BIND_PORT. */
const DEFAULT_ADOPTED_BIND_PORT = 3535;

export async function runUpdate(options: UpdateOptions): Promise<UpdateResult> {
  // One lock per host, before the first step, released whatever the outcome (#1240).
  const release = await acquireHostLock({
    proxyRoot: proxyRootOfDeployment(options.deployRoot),
    command: 'update',
    disabled: options.noHostLock === true,
    ...(options.lockTimeoutMinutes === undefined ? {} : { timeoutMinutes: options.lockTimeoutMinutes }),
    ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
  });
  try {
    return await runUpdateLocked(options);
  } finally {
    release();
  }
}

async function runUpdateLocked(options: UpdateOptions): Promise<UpdateResult> {
  // The precondition install does not have, and the reason this is its own
  // command: nothing to update is a different situation from nothing installed.
  //
  // But "nothing to update" is a question about the DEPLOYMENT, not about the
  // CLI's bookkeeping. Asking the second refused to update a live, serving
  // deployment because a JSON file was missing -- telling the operator there
  // was no deployment while they stood in one, and pointing them at `install`,
  // whose precondition is the opposite. Where the record is missing and the
  // evidence is there, ADOPT.
  const loaded = await resolveStateForUpdate(options);
  // ⚠ BEFORE ANY `composeArgv` CALL: a server installed by a pre-platform CLI
  // under an app-named project records none, and `composeProjectFor` would
  // then answer `compose` -- and `up -d` would start a second stack beside the
  // real one, on the bind port. Docker knows which project the containers are
  // in; see compose-project.ts. Never fails the update.
  const reconciled = await reconcileComposeProject({
    deployRoot: options.deployRoot,
    state: loaded,
    runCommand: options.runCommand ?? defaultRunCommand,
  });
  const state = reconciled.state ?? loaded;
  const startedAt = Date.now();

  const path = envFilePath(options.deployRoot);
  const journal = openJournal({
    deployRoot: options.deployRoot,
    command: 'update',
    secrets: existsSync(path) ? secretsFrom(parseEnvFile(readFileSync(path, 'utf8'))) : [],
  });
  // Announced at once, so a screen can show where the log is while it runs.
  options.hooks?.onJournal?.(journal.path);
  if (reconciled.message !== undefined) {
    journal.line(reconciled.message);
    options.hooks?.onProgress?.(reconciled.message);
  }

  const context: UpdateContext = {
    options,
    runCommand: options.runCommand ?? defaultRunCommand,
    journal,
    hooks: options.hooks,
    completed: new Set<string>(),
    // Appended by `runPipeline` as each step finishes; read by `deploy-info`.
    progress: [],
    state,
    ...(existsSync(path) ? { env: parseEnvFile(readFileSync(path, 'utf8')) } : {}),
  };

  // The app's steps (`registerDeployStep`, #715) go in after the built-in
  // step each one names; they see a narrow context, never this one.
  const steps = withRegisteredSteps('update', buildUpdateSteps(), (step: UpdateContext) => appStepContext('update', step, () => environmentOfUpdate(step)));
  const result = await runPipeline(steps, context);

  if (result.failed !== undefined) {
    journal.finish('failure', `${result.failed.id}: ${result.failed.detail ?? ''}`);
    // The last revision that DEPLOYED. `fetch` has already moved the checkout
    // (and, on a retry, the checkout's own previous HEAD is the broken
    // revision), so it is never named here; see `deployedHead`.
    const previous = context.previousSha ?? state.deployedHead ?? state.commitSha;

    throw new Error(
      `${result.failed.title} failed: ${result.failed.detail ?? 'unknown error'}\n` +
        `The full log is at ${journal.path}\n` +
        // An honest manual recovery path. A partially-applied migration cannot
        // be undone by checking out the old code, so this does not pretend to.
        `To go back to the previous revision: ${cliName()} deploy update --ref ${previous} --force`,
    );
  }

  if (context.unchanged === true) {
    journal.finish('success', 'already up to date');
    return {
      changed: false,
      commitSha: context.commitSha ?? state.commitSha,
      journalPath: journal.path,
      durationMs: Date.now() - startedAt,
      ...shownCredentials(options, context),
    };
  }

  // ⚠ ONLY THIS PATH APPENDS HISTORY: a failed update throws above, and an
  // unchanged one deployed nothing, so both leave the prior list untouched.
  const now = new Date().toISOString();
  const host = await hostFactsOf(context);
  const runtime = currentRuntime(context);
  const proxy = await observeProxy({
    domain: state.domain,
    bindPort: state.bindPort,
    proxyRoot: proxyRootFor(context),
    mode: runtime.mode,
    container: runtime.container,
    runCommand: context.runCommand,
  });
  // ⚠ MEASURED, NOT COPIED FROM `commitSha`: the version step may have
  // committed a bump that `publish-version` then pushed or rolled back out.
  // HEAD now is what the next `fetch` finds for an unmoved remote. Unreadable
  // means no marker (the previous rule), never a stale one.
  const deployedHead = await checkoutHead(options.deployRoot, context.runCommand);
  const history = appendHistory(state.history, {
    at: now,
    command: 'update',
    commitSha: (context.commitSha ?? state.commitSha) || null,
    previousCommitSha: (context.previousSha ?? state.commitSha) || null,
    ref: context.target?.ref ?? state.ref ?? null,
    durationMs: Date.now() - startedAt,
    cliVersion: cliVersion(),
    outcome: 'success',
  });

  writeState({
    // `context.state`, not `state`: a step may have recorded something on it
    // (`database-role` records --allow-superuser, #980).
    ...context.state,
    ref: context.target?.ref ?? state.ref,
    commitSha: context.commitSha ?? state.commitSha,
    previousSha: context.previousSha,
    deployedHead,
    lastDeployedAt: now,
    lastCommand: 'update',
    appctlVersion: cliVersion(),
    // The groups this run acted under: an explicit --group set replaces the
    // recorded one, and the always-on groups are added either way (#567). The
    // stack was just brought up with THOSE compose files, so `status`, the
    // next `update` and `uninstall` must name the same ones.
    groups: [...groupsOf(context)],
    // Only when `publish` ran: an update that did not touch the proxy has
    // learned nothing new about it, and keeps what was recorded.
    ...(context.proxyRuntime === undefined
      ? {}
      : { proxyMode: context.proxyRuntime.mode, proxyContainer: context.proxyRuntime.container }),
    host,
    history,
    proxy,
  } as DeployState);

  // The end-of-run rewrite of info.json; see install.ts's for why.
  const info = writeDeployInfo(options.deployRoot, {
    ...updateDeployInfo(context, now),
    proxy: proxyInfoOf(proxy),
    host,
    history,
  });
  journal.line(
    info.written
      ? `Wrote ${info.path}`
      : `warning: could not write ${info.path}: ${info.error ?? 'unknown'}`,
  );

  journal.finish('success');

  return {
    changed: true,
    ...(context.previousSha === undefined ? {} : { previousSha: context.previousSha }),
    commitSha: context.commitSha ?? state.commitSha,
    journalPath: journal.path,
    durationMs: Date.now() - startedAt,
    ...shownCredentials(options, context),
  };
}

/** The credentials a run provisioned, when -- and only when -- `--show-credentials` asked. */
function shownCredentials(
  options: UpdateOptions,
  context: UpdateContext,
): { credentials?: { user: string; password: string } } {
  return options.showCredentials === true && context.appCredentials !== undefined
    ? { credentials: context.appCredentials }
    : {};
}

