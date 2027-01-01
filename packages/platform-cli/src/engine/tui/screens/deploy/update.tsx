import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import { useEffect, useState, type ReactNode } from 'react';

import { releaseVersionProblem } from '@marinoscar/platform-contract/software-update';
import { runCommand, withSignal } from '../../../deploy/executor.js';
import type { DeployHooks } from '../../../deploy/hooks.js';
import { DEFAULT_APPS_ROOT, deployRootFor } from '../../../deploy/layout.js';
import { localReleaseBase, readReleaseBase, UnknownRefError } from '../../../deploy/release-base.js';
import { readState, type DeployState } from '../../../deploy/state.js';
import { runUpdate } from '../../../deploy/update.js';
import {
  advancedDefaults,
  advancedFields,
  advancedFromAnswers,
  advancedSummary,
  advancedValues,
  proxyOverrides,
  type AdvancedSettings,
} from './advanced-model.js';
import {
  AdvancedStep,
  ConfirmStep,
  FieldWizard,
  NameStep,
  ToggleStep,
  toggled,
  withFlags,
} from './fields.js';
import { optionsFromToggles, UPDATE_TOGGLES } from './flags-model.js';
import type { AppName } from './install-model.js';
import type { FieldSpec } from './model.js';
import { Frame } from '../../layout.js';
import { RunFrame, useDeployRun } from './run.js';
import { rerunCommand } from './run-model.js';

// =============================================================================
// `deploy update`, as a screen  (issue #406)
// =============================================================================
//
// `runUpdate`, with the flags the subcommand accepts actually reachable:
// --ref as a question, and --force/--no-cache/--skip-seed/--skip-proxy from
// UPDATE_TOGGLES. The screen this replaces offered none of them, so the one
// thing an operator most often wants from a TUI update - rebuild without the
// layer cache, because the build is reusing something stale - could only be
// had by leaving the TUI.
//
// ⚠ IT PASSES ITS OWN `runCommand`. The predecessor did not, which meant the
// abort controller reached every child process of install, doctor and status
// and NONE of update's: Esc during an update reported a cancel and left
// `docker compose build` running on the server. Update is the command run
// weekly, so that was the most-used path with the least honest cancel.
// =============================================================================

export interface UpdateScreenProps {
  onDone: () => void;
  /** The deployment this host already has, offered as the default name. */
  located: string | undefined;
}

/** The name, resolved, and where it runs: fixed once the Advanced step is done. */
interface Target {
  name: AppName & { resolved: string };
  settings: AdvancedSettings;
  state: DeployState | undefined;
}

type Step =
  | { kind: 'name' }
  | {
      kind: 'advanced';
      name: AppName & { resolved: string };
      defaults: AdvancedSettings;
      state: DeployState | undefined;
    }
  | { kind: 'ref'; target: Target; error?: string | undefined }
  | { kind: 'checking'; target: Target; ref: string }
  | { kind: 'version'; target: Target; ref: string; release: ReleaseAnswer }
  | { kind: 'flags'; target: Target; answers: ReadonlyMap<string, string> }
  | { kind: 'confirm'; target: Target; answers: ReadonlyMap<string, string> };

export function UpdateScreen({ onDone, located }: UpdateScreenProps): ReactNode {
  const [step, setStep] = useState<Step>({ kind: 'name' });
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  // Off while a text field owns the keyboard, on everywhere else - including
  // during the run, where Esc is the two-press cancel.
  const escapeActive = step.kind !== 'name' && step.kind !== 'ref' && step.kind !== 'version' && step.kind !== 'advanced';
  const run = useDeployRun({ onEscape: onDone, escapeActive });

  if (run.phase.kind !== 'idle') return <RunFrame action="update" run={run} />;

  if (step.kind === 'name') {
    return (
      <NameStep
        title="Update"
        located={located}
        appsRoot={DEFAULT_APPS_ROOT}
        onSubmit={(name) => {
          const resolved = name.resolved;
          if (resolved === undefined) return;
          const state = recordFor(deployRootFor(DEFAULT_APPS_ROOT, resolved));
          setStep({
            kind: 'advanced',
            name: { ...name, resolved },
            defaults: advancedDefaults(DEFAULT_APPS_ROOT, resolved, state),
            state,
          });
        }}
      />
    );
  }

  if (step.kind === 'advanced') {
    return (
      <AdvancedStep
        title={`Update — ${step.name.display}`}
        summary={advancedSummary('update', step.defaults)}
        fields={advancedFields('update', step.defaults, step.state)}
        onComplete={(answers) => {
          const settings =
            answers === undefined ? step.defaults : advancedFromAnswers(step.defaults, answers);
          const state =
            settings.deployRoot === step.defaults.deployRoot
              ? step.state
              : recordFor(settings.deployRoot);
          setStep({ kind: 'ref', target: { name: step.name, settings, state } });
        }}
      />
    );
  }

  if (step.kind === 'ref') {
    return (
      <FieldWizard
        key="ref"
        title={`Update — ${step.target.name.display}`}
        subtitle={`At ${step.target.settings.deployRoot}`}
        fields={[refField(step.target.state)]}
        initialError={step.error}
        onComplete={(answers) => {
          setStep({ kind: 'checking', target: step.target, ref: answers.get('__ref') ?? '' });
        }}
      />
    );
  }

  if (step.kind === 'checking') {
    return (
      <CheckingStep
        title={`Update — ${step.target.name.display}`}
        target={step.target}
        gitRef={step.ref}
        onResult={(result) => {
          setStep(
            result.kind === 'unknown-ref'
              ? { kind: 'ref', target: step.target, error: result.message }
              : { kind: 'version', target: step.target, ref: step.ref, release: result },
          );
        }}
      />
    );
  }

  if (step.kind === 'version') {
    return (
      <FieldWizard
        key="version"
        title={`Update — ${step.target.name.display}`}
        subtitle={step.release.note}
        fields={[versionField(step.release)]}
        onComplete={(answers) => {
          setStep({
            kind: 'flags',
            target: step.target,
            answers: new Map([['__ref', step.ref], ...answers]),
          });
        }}
      />
    );
  }

  if (step.kind === 'flags') {
    return (
      <ToggleStep
        title={`Update — ${step.target.name.display}`}
        toggles={UPDATE_TOGGLES}
        chosen={chosen}
        onToggle={(flag) => {
          setChosen((current) => toggled(current, flag));
        }}
        onContinue={() => {
          setStep({ kind: 'confirm', target: step.target, answers: step.answers });
        }}
      />
    );
  }

  return (
    <ConfirmStep
      action="update"
      answers={withFlags(
        new Map([
          ...advancedValues('update', step.target.settings, step.target.state),
          ...step.answers,
        ]),
        chosen,
      )}
      onNo={() => {
        setStep({ kind: 'flags', target: step.target, answers: step.answers });
      }}
      onYes={() => {
        const target = step.target;
        const answers = step.answers;
        const flags = chosen;
        run.start(
          async (signal, hooks) => await performUpdate(target, answers, flags, signal, hooks),
          {
            rerun: rerunCommand({
              action: 'update',
              name: target.name.resolved,
              values: new Map([
                ...advancedValues('update', target.settings, target.state),
                ['__ref', answers.get('__ref') ?? ''],
              ]),
              chosen: flags,
            }),
          },
        );
      }}
    />
  );
}

/** The state recorded for a deployment, or undefined when there is none to read. */
function recordFor(deployRoot: string): DeployState | undefined {
  try {
    return readState(deployRoot);
  } catch {
    // ⚠ An UNREADABLE record is not an absent one, but for prefilling the two
    // are the same: there is nothing to offer. `runUpdate` reports the real
    // problem properly, with the message this screen has no business guessing.
    return undefined;
  }
}

/** What the version question is judged against, and a line saying where that came from. */
export interface ReleaseAnswer {
  kind: 'release';
  floor: string;
  suggested: string;
  note: string;
}

/** What looking at the remote came to. */
export type ReleaseLookup = ReleaseAnswer | { kind: 'unknown-ref'; message: string };

/**
 * Looks at the code the update would deploy, so the version is judged against
 * it HERE and not minutes into the run (#1260). When the remote cannot be
 * reached, this server's own version stands in and the note says so; the run
 * then reports the real connection problem.
 */
export async function lookUpRelease(
  deployRoot: string,
  state: DeployState | undefined,
  gitRef: string,
  run: typeof runCommand = runCommand,
): Promise<ReleaseLookup> {
  try {
    const base = await readReleaseBase({
      deployRoot,
      state,
      ...(gitRef === '' ? {} : { ref: gitRef }),
      runCommand: run,
    });
    const running = base.deployedVersion === undefined ? '' : `This server runs ${base.deployedVersion}. `;
    return {
      kind: 'release',
      floor: base.floor,
      suggested: base.suggested,
      note: `${running}${base.ref} is at ${base.targetVersion ?? 'no version'}.`,
    };
  } catch (error) {
    if (error instanceof UnknownRefError) return { kind: 'unknown-ref', message: error.message };
  }
  const local = localReleaseBase(deployRoot, state);
  return {
    kind: 'release',
    ...local,
    note: 'Could not read the published version; judging against this server only.',
  };
}

function CheckingStep({
  title,
  target,
  gitRef,
  onResult,
}: {
  title: string;
  target: Target;
  gitRef: string;
  onResult: (result: ReleaseLookup) => void;
}): ReactNode {
  useEffect(() => {
    const controller = new AbortController();
    void lookUpRelease(target.settings.deployRoot, target.state, gitRef, withSignal(runCommand, controller.signal)).then(
      (result) => {
        if (!controller.signal.aborted) onResult(result);
      },
    );
    return () => controller.abort();
    // One lookup per mount: the step is replaced by its result.
  }, []);

  return (
    <Frame title={title} hints={['esc back']}>
      <Box>
        <Text>
          <Spinner type="dots" /> Checking which version is published…
        </Text>
      </Box>
    </Frame>
  );
}

/**
 * ⚠ The placeholder is the RECORDED ref, so pressing Enter through it keeps
 * the branch this deployment is actually following. An empty placeholder
 * stores `''`, which the calls below read as "not given": `runUpdate` then
 * follows whatever the state records.
 */
export function refField(state: DeployState | undefined): FieldSpec {
  return {
    key: '__ref',
    label: 'ref',
    help: 'Branch, tag or commit to move to. Empty follows the one this deployment already tracks.',
    placeholder: state?.ref ?? '',
    secret: false,
    prefilled: state?.ref !== undefined,
  };
}

/**
 * ⚠ The placeholder is a COMPUTED SUGGESTION, not a fact on disk - which is
 * why its value never reaches the printed rerun command: a suggestion computed
 * now and replayed later, after the version has moved, would pin the wrong
 * number rather than re-suggest a fresh one.
 */
export function versionField(release: Pick<ReleaseAnswer, 'floor' | 'suggested'>): FieldSpec {
  return {
    key: '__app_version',
    label: 'version',
    help: `The version this update is released as. Enter takes ${release.suggested}; your own must be above ${release.floor}.`,
    placeholder: release.suggested,
    secret: false,
    prefilled: false,
    validate: (value) =>
      value === '' ? undefined : releaseVersionProblem(value, release.floor, release.suggested),
  };
}

export async function performUpdate(
  target: Target,
  answers: ReadonlyMap<string, string>,
  chosen: ReadonlySet<string>,
  signal: AbortSignal,
  hooks: DeployHooks,
): Promise<string[]> {
  const ref = answers.get('__ref') ?? '';
  const appVersion = answers.get('__app_version') ?? '';

  const result = await runUpdate({
    deployRoot: target.settings.deployRoot,
    // Only what OVERRIDES the record; see `proxyOverrides`.
    ...proxyOverrides(target.settings, target.state),
    // Load-bearing: without it the abort reaches nothing. See the file header.
    runCommand: withSignal(runCommand, signal),
    // readline cannot ask a question while ink holds stdin in raw mode, so the
    // values were collected above and the wizard runs with nothing left to ask.
    nonInteractive: true,
    ...(ref === '' ? {} : { ref }),
    // Empty means "the suggestion was fine", exactly like `ref` above -- the
    // version step then suggests its own patch bump, computed fresh rather
    // than reusing what this screen prefilled minutes ago.
    ...(appVersion === '' ? {} : { appVersion }),
    // `--no-version-bump` and every other toggle land here as their real
    // option keys; `flags-model.test.ts` asserts the list against the
    // subcommand's own Commander definitions, so a toggle for a flag the CLI
    // does not declare is a failing test rather than a control that does
    // nothing.
    ...optionsFromToggles(UPDATE_TOGGLES, chosen),
    hooks,
  });

  return result.changed
    ? [`Updated to ${result.commitSha.slice(0, 12)}.`, `Log: ${result.journalPath}`]
    : ['Already up to date.'];
}
