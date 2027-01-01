import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  RUNNER_LOG_LINE_MAX,
  type RunnerEvent,
  type RunnerRunState,
  type RunnerRunStatus,
  type RunnerStep,
} from '@marinoscar/platform-contract/software-update';

import type { DeployHooks, StepResult } from '../hooks.js';
import type { Redactor } from '../journal.js';

import { atomicWrite } from './spool.js';

// =============================================================================
// The spool writer: DeployHooks -> status.json and events.jsonl
// =============================================================================
//
// One recorder per run. `status.json` is rewritten atomically on every step
// change and by `heartbeat()`; `events.jsonl` is append-only, one JSON object
// per line, `seq` counting from 1. Every string is redacted and clipped before
// it reaches either file, so a secret in a log line never lands in the spool
// the API container can read.
// =============================================================================

/** What a recorder needs. */
export interface RunRecorderOptions {
  /** `runs/<runId>`. */
  runDir: string;
  /** The run id. */
  runId: string;
  /** What the run does. */
  kind: 'update' | 'check';
  /** The CLI's name. */
  cliName: string;
  /** The CLI's version. */
  cliVersion: string;
  /** The whole pipeline up front, so unstarted steps read as `pending`. */
  steps: readonly { id: string; title: string }[];
  /** Redacts secrets from every string written. */
  redact: Redactor;
  /** The clock; a test seam. */
  now?: (() => Date) | undefined;
}

/** What a finished run records. */
export interface RunOutcome {
  /** The update's result. */
  result?: RunnerRunStatus['result'];
  /** Why it failed. */
  error?: { code: string; message: string };
  /** How to go back. */
  rollback?: { ref: string; force: true };
}

/**
 * Writes one run's `status.json` and `events.jsonl`.
 *
 * @stability experimental
 */
export class RunRecorder {
  private readonly statusPath: string;
  private readonly eventsPath: string;
  private readonly now: () => Date;
  private state: RunnerRunState = 'running';
  private readonly startedAt: string;
  private heartbeatAt: string;
  private finishedAt: string | undefined;
  private readonly steps: RunnerStep[];
  private currentStepId: string | undefined;
  private progress: string | undefined;
  private journalPath: string | undefined;
  private outcome: RunOutcome = {};
  private seq = 0;

  constructor(private readonly options: RunRecorderOptions) {
    this.now = options.now ?? (() => new Date());
    this.statusPath = join(options.runDir, 'status.json');
    this.eventsPath = join(options.runDir, 'events.jsonl');
    this.startedAt = this.now().toISOString();
    this.heartbeatAt = this.startedAt;
    this.steps = options.steps.map((step) => ({ id: step.id, title: this.clip(step.title), state: 'pending' as const }));
    mkdirSync(options.runDir, { recursive: true });
  }

  /** Redacts, then clips to {@link RUNNER_LOG_LINE_MAX}. */
  clip(text: string): string {
    const clean = this.options.redact(text);
    return clean.length > RUNNER_LOG_LINE_MAX ? `${clean.slice(0, RUNNER_LOG_LINE_MAX - 1)}…` : clean;
  }

  /** Records the run as started: a `state` event and the first status. */
  begin(): void {
    this.event({ type: 'state', state: 'running' });
    this.writeStatus();
  }

  /** Rewrites `status.json` with a fresh `heartbeatAt` (the 5 s timer). */
  heartbeat(): void {
    if (this.finishedAt !== undefined) return;
    this.writeStatus();
  }

  /** The hooks to hand to `runUpdate`. */
  hooks(): DeployHooks {
    return {
      onStepStart: ({ id, title }) => {
        const step = this.stepFor(id, title);
        step.state = 'running';
        step.startedAt = this.now().toISOString();
        this.currentStepId = id;
        this.event({ type: 'step_start', stepId: id, title: this.clip(title) });
        this.writeStatus();
      },
      onStepResult: (result: StepResult) => {
        const step = this.stepFor(result.id, result.title);
        const finished = this.now();
        step.state = result.outcome;
        step.finishedAt = finished.toISOString();
        step.durationMs = result.durationMs;
        if (result.detail !== undefined) step.detail = this.clip(result.detail);
        this.event({
          type: 'step_result',
          stepId: result.id,
          title: this.clip(result.title),
          outcome: result.outcome,
          durationMs: result.durationMs,
          ...(result.detail === undefined ? {} : { message: this.clip(result.detail) }),
        });
        this.writeStatus();
      },
      onLog: (line) => {
        this.event({ type: 'log', message: this.clip(line) });
      },
      onProgress: (message) => {
        this.progress = this.clip(message);
        this.event({ type: 'progress', message: this.progress });
        this.writeStatus();
      },
      onJournal: (path) => {
        this.journalPath = this.clip(path);
        this.writeStatus();
      },
    };
  }

  /** Closes the run in `state` with its outcome. */
  finish(state: RunnerRunState, outcome: RunOutcome = {}): void {
    this.state = state;
    this.finishedAt = this.now().toISOString();
    this.currentStepId = undefined;
    this.outcome = {
      ...(outcome.result === undefined ? {} : { result: outcome.result }),
      ...(outcome.error === undefined ? {} : { error: { code: outcome.error.code, message: this.clip(outcome.error.message) } }),
      ...(outcome.rollback === undefined ? {} : { rollback: outcome.rollback }),
    };
    this.event({ type: 'state', state });
    this.writeStatus();
  }

  /** The document as it would be written now. */
  snapshot(): RunnerRunStatus {
    return {
      v: 1,
      runId: this.options.runId,
      kind: this.options.kind,
      state: this.state,
      startedAt: this.startedAt,
      heartbeatAt: this.heartbeatAt,
      ...(this.finishedAt === undefined ? {} : { finishedAt: this.finishedAt }),
      cliName: this.options.cliName,
      cliVersion: this.options.cliVersion,
      steps: this.steps.map((step) => ({ ...step })),
      ...(this.currentStepId === undefined ? {} : { currentStepId: this.currentStepId }),
      ...(this.progress === undefined ? {} : { progress: this.progress }),
      eventSeq: this.seq,
      ...(this.journalPath === undefined ? {} : { journalPath: this.journalPath }),
      ...this.outcome,
    };
  }

  private stepFor(id: string, title: string): RunnerStep {
    const found = this.steps.find((step) => step.id === id);
    if (found !== undefined) return found;
    // A step the plan did not know (an app step): inserted when it starts.
    const added: RunnerStep = { id, title: this.clip(title), state: 'pending' };
    this.steps.push(added);
    return added;
  }

  private writeStatus(): void {
    this.heartbeatAt = this.now().toISOString();
    atomicWrite(this.statusPath, `${JSON.stringify(this.snapshot())}\n`);
  }

  private event(fields: Omit<RunnerEvent, 'seq' | 'ts'>): void {
    this.seq += 1;
    const line: RunnerEvent = { seq: this.seq, ts: this.now().toISOString(), ...fields };
    appendFileSync(this.eventsPath, `${JSON.stringify(line)}\n`, { mode: 0o644 });
  }
}
