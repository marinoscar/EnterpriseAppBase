// Fixtures of the software update slice tests (epic #1228, story #1233).
// Invented values only.
import {
  UPDATE_FORM_OPTIONS,
  UPDATE_STEPS,
  type RunnerEvent,
  type SoftwareUpdateForm,
  type SoftwareUpdateRun,
  type SoftwareUpdateStatus,
} from '@marinoscar/platform-contract/software-update';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { PlatformHostProvider } from '../../src/core/index.js';
import { createTestPlatformHost } from '../../src/testing/index.js';
import type { TestApiResponse, TestPlatformHost } from '../../src/testing/index.js';

export const RUN_ID = '0b6f2c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
export const OTHER_RUN_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
export const CHECK_ID = 'c4b3a291-8f7e-4d6c-9b5a-4f3e2d1c0b9a';
export const BASE = '/admin/software-update';

export function status(extra: Partial<SoftwareUpdateStatus> = {}): SoftwareUpdateStatus {
  return {
    runner: {
      installed: true,
      info: {
        v: 1,
        cliName: 'appctl',
        cliVersion: '0.1.0',
        cliPath: '/opt/app/cli.js',
        nodePath: '/usr/bin/node',
        deployRoot: '/srv/app',
        unitName: 'app-update-runner',
        installedAt: '2026-11-01T09:00:00.000Z',
      },
    },
    deployed: { version: '1.3.0', commitSha: 'abcdef1234567890', ref: 'main', deployedAt: '2026-11-20T10:00:00.000Z' },
    backup: { available: true },
    configured: true,
    ...extra,
  };
}

export function form(extra: Partial<SoftwareUpdateForm> = {}): SoftwareUpdateForm {
  return {
    defaults: { ref: 'main', appVersion: '1.4.0', backupFirst: true },
    options: [...UPDATE_FORM_OPTIONS],
    steps: [...UPDATE_STEPS],
    confirmation: 'UPDATE',
    ...extra,
  };
}

export function run(extra: Partial<SoftwareUpdateRun> = {}): SoftwareUpdateRun {
  return {
    id: RUN_ID,
    status: 'running',
    requestedById: 'person-a',
    credentialKind: 'session',
    noVersionBump: false,
    options: {},
    backupFirst: true,
    fromVersion: '1.3.0',
    fromSha: 'abcdef1234567890',
    steps: [
      { id: 'fetch', title: 'Fetch the code', state: 'ok', durationMs: 1200 },
      { id: 'build', title: 'Build the images', state: 'running' },
      { id: 'migrate', title: 'Migrate the database', state: 'pending' },
      { id: 'seed', title: 'Seed', state: 'skipped', detail: 'skipped by --skip-seed' },
    ],
    currentStepId: 'build',
    progress: 'Building image api',
    createdAt: '2026-12-01T10:00:00.000Z',
    startedAt: '2026-12-01T10:00:05.000Z',
    ...extra,
  };
}

export function event(seq: number, extra: Partial<RunnerEvent> = {}): RunnerEvent {
  return { seq, ts: '2026-12-01T10:00:06.000Z', type: 'log', message: `line ${seq}`, ...extra };
}

/** The `after` query value of an events request. */
export function afterOf(path: string): number {
  return Number(new URL(path, 'http://x').searchParams.get('after') ?? '0');
}

export function hostWith(
  responses: Record<string, TestApiResponse>,
  permissions: readonly string[] = ['software_update:read', 'software_update:write'],
): TestPlatformHost {
  return createTestPlatformHost({ permissions, responses });
}

export function renderWith(host: TestPlatformHost, element: ReactElement, path = '/admin/settings/software-update') {
  return render(
    <PlatformHostProvider host={host}>
      <MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>
    </PlatformHostProvider>,
  );
}
