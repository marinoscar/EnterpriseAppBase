/**
 * `/admin/settings/software-update` — the WIRE contract (issue #1233, epic
 * #1228).
 *
 * Nothing is mocked but the network (MSW): the packaged page, its hooks, the
 * app's transport (`services/api.ts`, which unwraps the `{ data }` envelope
 * and maps error bodies) and the permissions of `mockAdminUser`. Proved here:
 *
 *   1. the envelope is unwrapped: the deployed version renders;
 *   2. Next on the Version step checks the chosen ref over the wire (#1260),
 *      and the wizard's body reaches the wire as the API's schema expects, with
 *      the typed confirmation word;
 *   3. a 409 `{ code, message }` body becomes the page's sentence inside the
 *      wizard, not a generic failure;
 *   4. the progress view follows the run and its events cursor (`after`);
 *   5. a `slots.BeforeContent` renders above the page's own content;
 *   6. the wizard and the run view work on a page of an app's own.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render, mockAdminUser } from '../../utils/test-utils';
import { server } from '../../mocks/server';
import SoftwareUpdatePage, {
  SoftwareUpdateRunView,
  SoftwareUpdateWizard,
} from '@marinoscar/platform-web/software-update/ui';
import { createSoftwareUpdateApi } from '@marinoscar/platform-web/software-update/headless';
import {
  UPDATE_FORM_OPTIONS,
  UPDATE_STEPS,
  startSoftwareUpdateRequestSchema,
  type SoftwareUpdateRun,
  type SoftwareUpdateStatus,
} from '@marinoscar/platform-contract/software-update';

const RUN_ID = '0b6f2c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
const CHECK_ID = 'c4b3a291-8f7e-4d6c-9b5a-4f3e2d1c0b9a';

const statusFixture: SoftwareUpdateStatus = {
  runner: { installed: true },
  deployed: { version: '2.0.1', commitSha: 'feedface12345678', ref: 'main', deployedAt: '2026-11-20T10:00:00.000Z' },
  backup: { available: true },
  configured: true,
};

const queuedRun: SoftwareUpdateRun = {
  id: RUN_ID,
  status: 'running',
  requestedById: 'admin-user-id',
  credentialKind: 'session',
  noVersionBump: false,
  options: {},
  backupFirst: true,
  steps: [],
  progress: 'Pulling the repository',
  createdAt: '2026-12-01T10:00:00.000Z',
};

function mockReads(eventAfters: number[]) {
  server.use(
    http.get('*/api/admin/software-update', () => HttpResponse.json({ data: statusFixture })),
    http.get('*/api/admin/software-update/form', () =>
      HttpResponse.json({
        data: {
          defaults: { ref: 'main', appVersion: '2.1.0', backupFirst: true },
          options: UPDATE_FORM_OPTIONS,
          steps: UPDATE_STEPS,
          confirmation: 'UPDATE',
        },
      }),
    ),
    http.get('*/api/admin/software-update/runs', () =>
      HttpResponse.json({ data: { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0 } }),
    ),
    http.get(`*/api/admin/software-update/runs/${RUN_ID}`, () => HttpResponse.json({ data: queuedRun })),
    http.get(`*/api/admin/software-update/runs/${RUN_ID}/events`, ({ request }) => {
      const after = Number(new URL(request.url).searchParams.get('after') ?? '0');
      eventAfters.push(after);
      return HttpResponse.json({
        data:
          after === 0
            ? { events: [{ seq: 1, ts: '2026-12-01T10:00:01.000Z', type: 'log', message: 'git fetch origin' }], nextAfter: 1, done: false }
            : { events: [], nextAfter: after, done: false },
      });
    }),
  );
}

describe('SoftwareUpdatePage — wire contract', () => {
  beforeEach(() => {
    server.resetHandlers();
  });

  it('unwraps the envelope, sends the wizard body, shows a 409 in words, then follows the run', async () => {
    const afters: number[] = [];
    const bodies: unknown[] = [];
    mockReads(afters);
    const checks: unknown[] = [];
    server.use(
      http.post('*/api/admin/software-update/check', async ({ request }) => {
        checks.push(await request.json());
        return HttpResponse.json({ data: { runId: CHECK_ID } }, { status: 202 });
      }),
      http.get('*/api/admin/software-update', () =>
        HttpResponse.json({
          data: {
            ...statusFixture,
            ...(checks.length === 0
              ? {}
              : {
                  lastCheck: {
                    v: 1,
                    runId: CHECK_ID,
                    checkedAt: new Date().toISOString(),
                    ok: true,
                    deployed: { version: '2.0.1' },
                    remote: { ref: 'v2.1.0', sha: 'cafebabe12345678', commitsBehind: 2, latestTags: [], version: '2.0.1' },
                    versionFloor: '2.0.1',
                    suggestedVersion: '2.1.0',
                  },
                }),
          },
        }),
      ),
      http.post('*/api/admin/software-update/runs', async ({ request }) => {
        bodies.push(await request.json());
        if (bodies.length === 1) {
          return HttpResponse.json(
            { statusCode: 409, code: 'SOFTWARE_UPDATE_ACTIVE', message: 'A software update is already in progress.' },
            { status: 409 },
          );
        }
        return HttpResponse.json(
          { data: { run: { ...queuedRun, status: 'queued' }, links: { self: 's', events: 'e' } } },
          { status: 202 },
        );
      }),
    );

    const user = userEvent.setup();
    render(<SoftwareUpdatePage statusPollMs={0} runPollMs={100} checkPollMs={20} />, { wrapperOptions: { user: mockAdminUser } });

    expect(await screen.findByText('2.0.1')).toBeInTheDocument();
    const update = screen.getByRole('button', { name: 'Update…' });
    await waitFor(() => expect(update).toBeEnabled());
    await user.click(update);

    const dialog = await screen.findByRole('dialog', { name: 'Update the application' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Ref' }), 'v2.1.0');
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    await within(dialog).findByRole('switch', { name: 'Back up the database first' });
    expect(checks).toEqual([{ ref: 'v2.1.0' }]);
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    expect(within(dialog).queryByText(/could not be checked in advance/)).toBeNull();
    await user.type(within(dialog).getByRole('textbox', { name: 'Type UPDATE to confirm' }), 'UPDATE');
    await user.click(within(dialog).getByRole('button', { name: 'Start update' }));

    expect(await within(dialog).findByText(/already queued or running/)).toBeInTheDocument();
    expect(bodies[0]).toEqual({
      confirmation: 'UPDATE',
      ref: 'v2.1.0',
      appVersion: '2.1.0',
      options: {},
      backupFirst: true,
    });
    expect(startSoftwareUpdateRequestSchema.safeParse(bodies[0]).success).toBe(true);

    await user.click(within(dialog).getByRole('button', { name: 'Start update' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update the application' })).toBeNull());
    expect(await screen.findByRole('heading', { name: 'Update in progress' })).toBeInTheDocument();
    expect(await screen.findByText('git fetch origin')).toBeInTheDocument();
    expect(screen.getByText('Pulling the repository')).toBeInTheDocument();
    await waitFor(() => expect(afters).toContain(1), { timeout: 5000 });
    expect(afters[0]).toBe(0);
  });

  it('renders a BeforeContent slot above its own content', async () => {
    mockReads([]);
    render(
      <SoftwareUpdatePage statusPollMs={0} slots={{ BeforeContent: () => <p>Change window: weekends only.</p> }} />,
      { wrapperOptions: { user: mockAdminUser } },
    );
    expect(await screen.findByText('Change window: weekends only.')).toBeInTheDocument();
    expect(await screen.findByText('2.0.1')).toBeInTheDocument();
  });

  it('lets an app place the wizard and the run view on a page of its own', async () => {
    mockReads([]);
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(
      <>
        <SoftwareUpdateWizard
          open
          form={{ defaults: { backupFirst: false }, options: [...UPDATE_FORM_OPTIONS], steps: [...UPDATE_STEPS], confirmation: 'UPDATE' }}
          backup={{ available: false, reason: 'No backup storage.' }}
          onSubmit={onSubmit}
          onClose={() => {}}
        />
      </>,
      { wrapperOptions: { user: mockAdminUser } },
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('switch', { name: 'Back up the database first' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByRole('textbox', { name: 'Type UPDATE to confirm' }), 'UPDATE');
    await user.click(screen.getByRole('button', { name: 'Start update' }));
    expect(onSubmit).toHaveBeenCalledWith({ confirmation: 'UPDATE', options: {}, backupFirst: false });
  });

  it('follows a run through the client over the app transport', async () => {
    mockReads([]);
    render(<SoftwareUpdateRunView runId={RUN_ID} fallbackSteps={UPDATE_STEPS} canWrite={false} pollIntervalMs={100} />, {
      wrapperOptions: { user: mockAdminUser },
    });
    expect(await screen.findByText('git fetch origin')).toBeInTheDocument();
    // The steps the runner has not reported yet are drawn pending.
    expect(screen.getByRole('list', { name: 'Update steps' }).querySelectorAll('[data-step-state="pending"]').length).toBe(
      UPDATE_STEPS.length,
    );
    expect(screen.queryByRole('button', { name: 'Cancel update' })).toBeNull();
    expect(typeof createSoftwareUpdateApi).toBe('function');
  });
});
