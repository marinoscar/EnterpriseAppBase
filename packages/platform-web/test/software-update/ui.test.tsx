// The software update UI (epic #1228, story #1233): the version card, the
// runner and configuration notices, the update wizard (the typed
// confirmation, "Don't bump the version", the backup switch, an inline 409,
// the body it sends), the progress view (step states, the restart banner, the
// result), roll back prefilling the wizard, the history and the admin card.
import { configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { startSoftwareUpdateRequestSchema } from '@marinoscar/platform-contract/software-update';

import { NUMERIC_DATE_TIME, formatDateTime } from '../../src/core/index.js';
import { createTestApiError } from '../../src/testing/index.js';
import {
  SOFTWARE_UPDATE_PAGE_TITLE,
  SoftwareUpdatePage,
  SoftwareUpdateRunView,
  SoftwareUpdateWizard,
  softwareUpdateAdminSections,
} from '../../src/software-update/ui/index.js';
import { BASE, CHECK_ID, OTHER_RUN_ID, RUN_ID, event, form, hostWith, renderWith, run, status } from './fixtures.js';

// The first render cold-loads the data grid; on a loaded runner that can pass
// the 1 s default of `findBy*`.
configure({ asyncUtilTimeout: 5000 });

const EMPTY_PAGE = { items: [], total: 0, page: 1, pageSize: 10, totalPages: 0 };

function basics(extra: Record<string, unknown> = {}) {
  return {
    [`GET ${BASE}`]: status(),
    [`GET ${BASE}/form`]: form(),
    [`GET ${BASE}/runs`]: EMPTY_PAGE,
    ...extra,
  };
}

function goToReview() {
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
}

describe('SoftwareUpdatePage: overview', () => {
  it('shows the deployed version, the runner chip and the write controls', async () => {
    renderWith(hostWith(basics()), <SoftwareUpdatePage statusPollMs={0} />);
    expect(await screen.findByText('1.3.0')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Software update', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('abcdef1')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();
    expect(screen.getByText('Runner installed')).toBeInTheDocument();
    expect(screen.queryByText(/runs as/)).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Update…' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeEnabled();
  });

  it('shows the account the runner runs as when runner.json records it', async () => {
    const { runner } = status();
    const withUser = { ...runner, info: runner.info ? { ...runner.info, user: 'deployer' } : undefined };
    renderWith(
      hostWith(basics({ [`GET ${BASE}`]: status({ runner: withUser }) })),
      <SoftwareUpdatePage statusPollMs={0} />,
    );
    expect(await screen.findByText('Runner installed')).toBeInTheDocument();
    expect(screen.getByText('runs as deployer')).toBeInTheDocument();
  });

  it('is read-only without software_update:write', async () => {
    renderWith(hostWith(basics(), ['software_update:read']), <SoftwareUpdatePage statusPollMs={0} />);
    expect(await screen.findByText('1.3.0')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Software update (read-only)', level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check for updates' })).toBeNull();
  });

  it('explains a missing runner with a copyable install command, and disables Update', async () => {
    renderWith(
      hostWith(basics({ [`GET ${BASE}`]: status({ runner: { installed: false, problem: 'runner.json is missing.' } }) })),
      <SoftwareUpdatePage statusPollMs={0} />,
    );
    expect(await screen.findByText('The host update runner is not installed')).toBeInTheDocument();
    expect(screen.getByText('Runner not installed')).toBeInTheDocument();
    expect(screen.getByText('sudo env "PATH=$PATH" appctl deploy runner install')).toBeInTheDocument();
    expect(screen.getByText(/from the deployment folder/)).toBeInTheDocument();
    expect(screen.queryByText(/runs as/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy the install command' })).toBeInTheDocument();
    expect(screen.getByText(/runner\.json is missing\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update…' })).toBeDisabled();
  });

  it('explains a deployment that is not configured, and disables Update', async () => {
    renderWith(hostWith(basics({ [`GET ${BASE}`]: status({ configured: false }) })), <SoftwareUpdatePage statusPollMs={0} />);
    expect(await screen.findByText('Software update is not configured')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
  });

  it('checks for updates and shows commits behind, the latest tags and the suggested version', async () => {
    let checked = false;
    const lastCheck = {
      v: 1 as const,
      runId: CHECK_ID,
      checkedAt: '2026-12-01T10:00:00.000Z',
      ok: true,
      deployed: {},
      remote: { ref: 'main', sha: '99887766554433', commitsBehind: 4, latestTags: ['v1.4.0', 'v1.3.0'] },
      suggestedVersion: '1.4.0',
    };
    const host = hostWith(
      basics({
        [`POST ${BASE}/check`]: () => {
          checked = true;
          return { runId: CHECK_ID };
        },
        [`GET ${BASE}`]: () => (checked ? status({ lastCheck }) : status()),
      }),
    );
    renderWith(host, <SoftwareUpdatePage statusPollMs={0} checkPollMs={5} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText('4 commits behind on main')).toBeInTheDocument();
    expect(screen.getByText('v1.4.0')).toBeInTheDocument();
    expect(screen.getByText('v1.3.0')).toBeInTheDocument();
    expect(screen.getByText('Suggested version: 1.4.0')).toBeInTheDocument();
  });

  it('shows a failed check’s message', async () => {
    const lastCheck = {
      v: 1 as const,
      runId: CHECK_ID,
      checkedAt: '2026-12-01T10:00:00.000Z',
      ok: false,
      error: { code: 'FETCH_FAILED', message: 'Could not reach the git remote.' },
      deployed: {},
    };
    renderWith(hostWith(basics({ [`GET ${BASE}`]: status({ lastCheck }) })), <SoftwareUpdatePage statusPollMs={0} />);
    expect(await screen.findByText('The check failed')).toBeInTheDocument();
    expect(screen.getByText('Could not reach the git remote.')).toBeInTheDocument();
  });
});

describe('SoftwareUpdateWizard', () => {
  function renderWizard(props: Partial<Parameters<typeof SoftwareUpdateWizard>[0]> = {}) {
    const onSubmit = vi.fn();
    renderWith(
      hostWith({}),
      <SoftwareUpdateWizard open form={form()} backup={{ available: true }} trackedRef="main" onSubmit={onSubmit} onClose={() => {}} {...props} />,
    );
    return onSubmit;
  }

  it('prefills the version, and "Don\'t bump the version" disables it', () => {
    renderWizard();
    const version = screen.getByRole('textbox', { name: 'App version' });
    expect(version).toHaveValue('1.4.0');
    expect(screen.getByRole('textbox', { name: 'Ref' })).toHaveAttribute('placeholder', 'main');
    fireEvent.click(screen.getByRole('checkbox', { name: "Don't bump the version" }));
    expect(version).toBeDisabled();
  });

  it('refuses an unsafe ref before the next step', () => {
    renderWizard();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ref' }), { target: { value: '../main' } });
    expect(screen.getByText('Not a valid branch, tag or commit name.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('offers a switch per form option, and the backup switch is disabled with the reason when unavailable', () => {
    renderWizard({ backup: { available: false, reason: 'Object storage is not configured.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    for (const option of form().options) {
      expect(screen.getByRole('switch', { name: option.label })).not.toBeChecked();
    }
    expect(screen.getAllByRole('switch').length).toBe(form().options.length + 1);
    const backup = screen.getByRole('switch', { name: 'Back up the database first' });
    expect(backup).toBeDisabled();
    expect(backup).not.toBeChecked();
    expect(screen.getByText('Object storage is not configured.')).toBeInTheDocument();
  });

  it('enables Start only once UPDATE is typed, and sends a body the API accepts', () => {
    const onSubmit = renderWizard();
    fireEvent.change(screen.getByRole('textbox', { name: 'Ref' }), { target: { value: 'v1.4.0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getAllByRole('switch')[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const start = screen.getByRole('button', { name: 'Start update' });
    expect(start).toBeDisabled();
    const confirm = screen.getByRole('textbox', { name: 'Type UPDATE to confirm' });
    fireEvent.change(confirm, { target: { value: 'update' } });
    expect(start).toBeDisabled();
    fireEvent.change(confirm, { target: { value: 'UPDATE' } });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const body = onSubmit.mock.calls[0]![0];
    const firstOption = form().options[0]!.option;
    expect(body).toEqual({ confirmation: 'UPDATE', ref: 'v1.4.0', appVersion: '1.4.0', options: { [firstOption]: true }, backupFirst: true });
    expect(startSoftwareUpdateRequestSchema.safeParse(body).success).toBe(true);
  });

  it('sends noVersionBump instead of a version', () => {
    const onSubmit = renderWizard();
    fireEvent.click(screen.getByRole('checkbox', { name: "Don't bump the version" }));
    goToReview();
    fireEvent.change(screen.getByRole('textbox', { name: 'Type UPDATE to confirm' }), { target: { value: 'UPDATE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start update' }));
    const body = onSubmit.mock.calls[0]![0];
    expect(body.noVersionBump).toBe(true);
    expect(body.appVersion).toBeUndefined();
    expect(startSoftwareUpdateRequestSchema.safeParse(body).success).toBe(true);
  });
});

describe('SoftwareUpdatePage: starting an update', () => {
  it('shows a 409 inline in the wizard, then follows the started run', async () => {
    let attempts = 0;
    const host = hostWith(
      basics({
        [`POST ${BASE}/runs`]: () => {
          attempts += 1;
          if (attempts === 1) throw createTestApiError(409, 'busy', 'SOFTWARE_UPDATE_ACTIVE');
          return { run: run({ status: 'queued', steps: [] }), links: { self: 's', events: 'e' } };
        },
        [`GET ${BASE}/runs/${RUN_ID}`]: run(),
        [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [event(1, { message: 'Pulling main' })], nextAfter: 1, done: false },
      }),
    );
    renderWith(host, <SoftwareUpdatePage statusPollMs={0} runPollMs={50} />);
    const update = await screen.findByRole('button', { name: 'Update…' });
    await waitFor(() => expect(update).toBeEnabled());
    fireEvent.click(update);
    const dialog = await screen.findByRole('dialog', { name: 'Update the application' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Type UPDATE to confirm' }), { target: { value: 'UPDATE' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start update' }));
    expect(await within(dialog).findByText(/already queued or running/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start update' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update the application' })).toBeNull());
    expect(await screen.findByRole('heading', { name: 'Update in progress' })).toBeInTheDocument();
    expect(await screen.findByText('Pulling main')).toBeInTheDocument();
    expect(host.requests.filter((r) => r.method === 'POST' && r.path === `${BASE}/runs`)[1]?.body).toMatchObject({
      confirmation: 'UPDATE',
      backupFirst: true,
    });
  });
});

describe('SoftwareUpdateRunView', () => {
  it('shows a line once when the server repeats the same page of events (#1237)', async () => {
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: run(),
      [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [event(1, { message: 'Pulling main' })], nextAfter: 1, done: false },
    });
    renderWith(host, <SoftwareUpdateRunView runId={RUN_ID} canWrite pollIntervalMs={20} />);
    const eventReads = () => host.requests.filter((r) => r.path.includes('/events')).length;
    await waitFor(() => expect(eventReads()).toBeGreaterThanOrEqual(4), { timeout: 5000 });
    const log = screen.getByRole('log', { name: 'Update log' });
    expect(within(log).getAllByText('Pulling main')).toHaveLength(1);
  });

  it('draws each step with its state, the progress text and the log', async () => {
    renderWith(
      hostWith({
        [`GET ${BASE}/runs/${RUN_ID}`]: run(),
        [`GET ${BASE}/runs/${RUN_ID}/events`]: {
          events: [event(1, { type: 'step_start', title: 'Build the images' }), event(2, { message: 'Step 3/9 : RUN npm ci' })],
          nextAfter: 2,
          done: false,
        },
      }),
      <SoftwareUpdateRunView runId={RUN_ID} canWrite pollIntervalMs={50} />,
    );
    const steps = await screen.findByRole('list', { name: 'Update steps' });
    await waitFor(() => expect(within(steps).getAllByRole('listitem')).toHaveLength(4));
    const items = within(steps).getAllByRole('listitem');
    expect(items.map((item) => item.getAttribute('data-step-state'))).toEqual(['ok', 'running', 'pending', 'skipped']);
    expect(within(items[0]!).getByText(/Done · 1\.2 s/)).toBeInTheDocument();
    expect(within(items[3]!).getByText(/skipped by --skip-seed/)).toBeInTheDocument();
    expect(screen.getByText('Building image api')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '2 of 4 steps finished' })).toBeInTheDocument();
    const log = screen.getByRole('log', { name: 'Update log' });
    expect(await within(log).findByText('▶ Build the images')).toBeInTheDocument();
    expect(within(log).getByText('Step 3/9 : RUN npm ci')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel update' })).toBeInTheDocument();
  });

  it('shows the reconnecting banner while the server answers 503, and clears it once it answers again', async () => {
    let reads = 0;
    let restarting = true;
    renderWith(
      hostWith({
        [`GET ${BASE}/runs/${RUN_ID}`]: () => {
          reads += 1;
          if (reads > 1 && restarting) throw createTestApiError(503, 'Service Unavailable');
          return run();
        },
        [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 0, done: false },
      }),
      <SoftwareUpdateRunView runId={RUN_ID} canWrite pollIntervalMs={50} />,
    );
    expect(await screen.findByText('The server is restarting as part of the update — reconnecting…')).toBeInTheDocument();
    restarting = false;
    await waitFor(() => expect(screen.queryByText(/The server is restarting/)).toBeNull());
  });

  it('cancels after a confirmation', async () => {
    let cancelled = false;
    const host = hostWith({
      [`GET ${BASE}/runs/${RUN_ID}`]: () => (cancelled ? run({ status: 'cancelled', finishedAt: '2026-12-01T10:01:00.000Z' }) : run()),
      [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 0, done: false },
      [`POST ${BASE}/runs/${RUN_ID}/cancel`]: () => {
        cancelled = true;
        return run({ status: 'cancelled' });
      },
    });
    renderWith(host, <SoftwareUpdateRunView runId={RUN_ID} canWrite pollIntervalMs={50} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel update' }));
    const confirm = await screen.findByRole('dialog', { name: 'Cancel this update?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel update' }));
    expect(await screen.findByText('Update cancelled')).toBeInTheDocument();
    expect(host.requests.some((r) => r.method === 'POST' && r.path === `${BASE}/runs/${RUN_ID}/cancel`)).toBe(true);
  });

  it('shows a succeeded run from and to, its duration and the journal path', async () => {
    renderWith(
      hostWith({
        [`GET ${BASE}/runs/${RUN_ID}`]: run({
          status: 'succeeded',
          toVersion: '1.4.0',
          toSha: '1122334455667788',
          changed: true,
          finishedAt: '2026-12-01T10:04:05.000Z',
          journalPath: '/srv/app/journal/update-1.log',
        }),
        [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 0, done: true },
      }),
      <SoftwareUpdateRunView runId={RUN_ID} canWrite pollIntervalMs={50} />,
    );
    expect(await screen.findByText('Updated from 1.3.0 (abcdef1) to 1.4.0 (1122334)')).toBeInTheDocument();
    expect(screen.getByText(/Took 4m 00s/)).toBeInTheDocument();
    expect(screen.getByText('/srv/app/journal/update-1.log')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel update' })).toBeNull();
  });

  it('says "Already up to date" when nothing moved', async () => {
    renderWith(
      hostWith({
        [`GET ${BASE}/runs/${RUN_ID}`]: run({ status: 'succeeded', changed: false, finishedAt: '2026-12-01T10:01:00.000Z' }),
        [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 0, done: true },
      }),
      <SoftwareUpdateRunView runId={RUN_ID} canWrite pollIntervalMs={50} />,
    );
    expect(await screen.findByText('Already up to date')).toBeInTheDocument();
  });
});

describe('SoftwareUpdatePage: failure and roll back', () => {
  it('explains the failure and opens the wizard prefilled with the rollback ref and force on', async () => {
    const failed = run({
      status: 'failed',
      finishedAt: '2026-12-01T10:03:00.000Z',
      lastError: { code: 'UPDATE_FAILED', message: 'step migrate failed' },
      rollback: { ref: 'abcdef1234567890', force: true },
    });
    renderWith(
      hostWith(
        basics({
          [`GET ${BASE}/runs`]: { items: [failed], total: 1, page: 1, pageSize: 10, totalPages: 1 },
          [`GET ${BASE}/runs/${RUN_ID}`]: failed,
          [`GET ${BASE}/runs/${RUN_ID}/events`]: { events: [], nextAfter: 0, done: true },
        }),
      ),
      <SoftwareUpdatePage statusPollMs={0} runPollMs={50} />,
    );
    // The Started cell is a button that opens the run.
    const started = formatDateTime(failed.createdAt, NUMERIC_DATE_TIME);
    fireEvent.click((await screen.findAllByRole('button', { name: started }))[0]!);
    expect(await screen.findByText('Update failed')).toBeInTheDocument();
    expect(screen.getByText(/The update failed on the host\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Roll back' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll back' });
    expect(within(dialog).getByRole('textbox', { name: 'Ref' })).toHaveValue('abcdef1234567890');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    const force = form().options.find((option) => option.option === 'force')!;
    expect(within(dialog).getByRole('switch', { name: force.label })).toBeChecked();
  });

  it('lists the history with status chips and from → to', async () => {
    renderWith(
      hostWith(
        basics({
          [`GET ${BASE}/runs`]: {
            items: [
              run({ status: 'succeeded', toVersion: '1.4.0', finishedAt: '2026-12-01T10:02:00.000Z' }),
              run({ id: OTHER_RUN_ID, status: 'lost' }),
            ],
            total: 2,
            page: 1,
            pageSize: 10,
            totalPages: 1,
          },
        }),
      ),
      <SoftwareUpdatePage statusPollMs={0} />,
    );
    expect((await screen.findAllByText('Succeeded')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Lost').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1\.3\.0 \(abcdef1\) → 1\.4\.0/).length).toBeGreaterThan(0);
  });
});

describe('softwareUpdateAdminSections', () => {
  it('is one Operations card on the route, gated on the exact read permission the controller enforces', () => {
    expect(softwareUpdateAdminSections.operations).toHaveLength(1);
    const card = softwareUpdateAdminSections.operations[0]!;
    expect(card).toMatchObject({
      title: SOFTWARE_UPDATE_PAGE_TITLE,
      path: '/admin/settings/software-update',
      permission: 'software_update:read',
    });
    expect('feature' in card).toBe(false);
    expect(typeof card.Icon).not.toBe('string');
  });
});
