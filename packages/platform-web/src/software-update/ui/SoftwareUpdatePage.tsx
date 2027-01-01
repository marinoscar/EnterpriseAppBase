// =============================================================================
// SoftwareUpdatePage (epic #1228, story #1233): `/admin/settings/software-update`
// =============================================================================
//
// What is deployed, "Check for updates", the host runner's state, the update
// wizard, the progress and result of the active (or a chosen) run, and the run
// history. Reads need `software_update:read` (the card and the route); Check,
// Update, Cancel and Roll back are drawn only for a viewer holding
// `software_update:write`. The API enforces both, and decides whether an update
// may start: the page only presents and collects.
// =============================================================================

import SystemUpdateAltOutlinedIcon from '@mui/icons-material/SystemUpdateAltOutlined';
import SyncIcon from '@mui/icons-material/Sync';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Container,
  LinearProgress,
  Link,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useCallback, useMemo, useState, type ReactElement } from 'react';

import type {
  CheckResult,
  RollbackPlan,
  SoftwareUpdateRun,
  SoftwareUpdateStatus,
  StartSoftwareUpdateInput,
} from '@marinoscar/platform-contract/software-update';

import { NUMERIC_DATE_TIME, PageSlotsFrame, formatDateTime, useDisplayTimeZone, usePlatformViewer } from '../../core/index.js';
import type { PageSlotsBase } from '../../core/index.js';
import { DataTable, type DataTableColumn, type DataTableRowAction } from '../../datatable/index.js';
import {
  SOFTWARE_UPDATE_VERSION_CHECK_POLL_MS,
  SOFTWARE_UPDATE_VERSION_CHECK_TIMEOUT_MS,
  formatSoftwareUpdateDuration,
  shortSha,
  softwareUpdateRunDurationMs,
  softwareUpdateStatusLabel,
  softwareUpdateVersionText,
  useSoftwareUpdateActions,
  useSoftwareUpdateCheck,
  useSoftwareUpdateForm,
  useSoftwareUpdateRuns,
  useSoftwareUpdateStatus,
} from '../headless/index.js';
import { useVisiblePolling } from '../internal/use-visible-polling.js';
import { SOFTWARE_UPDATE_PAGE_DESCRIPTION, SOFTWARE_UPDATE_PAGE_TITLE } from './copy.js';
import { CopyableText, RunStatusChip } from './parts.js';
import { SoftwareUpdateRunView } from './SoftwareUpdateRunView.js';
import {
  SoftwareUpdateWizard,
  type SoftwareUpdateVersionCheckInput,
  type SoftwareUpdateWizardInitial,
} from './SoftwareUpdateWizard.js';

const WRITE_PERMISSION = 'software_update:write';
const HISTORY_PAGE_SIZE = 10;

/**
 * The slots of {@link SoftwareUpdatePage}: the page-slot contract.
 *
 * @example
 * ```tsx
 * <SoftwareUpdatePage slots={{ BeforeContent: ChangeWindowNotice }} />
 * ```
 *
 * @extensionPoint slot
 * @stability experimental
 */
export type SoftwareUpdatePageSlots = PageSlotsBase;

/**
 * Props of {@link SoftwareUpdatePage}.
 *
 * @stability experimental
 */
export interface SoftwareUpdatePageProps {
  /** Optional extension slots; omitted, the page renders exactly its own markup. */
  slots?: SoftwareUpdatePageSlots;
  /** How often the status is re-read while no run is shown. Default 15 s; 0 never. */
  statusPollMs?: number;
  /** The progress view's poll period. Default 2 s. */
  runPollMs?: number;
  /** How often a check re-reads the status while waiting. Default 2 s for "Check for updates", 1 s in the wizard. */
  checkPollMs?: number;
}

/** The newer of two checks: one read here and one the status carries. */
function newerCheck(a: CheckResult | null, b: CheckResult | null): CheckResult | null {
  if (a === null || b === null) return a ?? b;
  return Date.parse(b.checkedAt) > Date.parse(a.checkedAt) ? b : a;
}

const when = (value: string | null | undefined): string => (value ? formatDateTime(value, NUMERIC_DATE_TIME) : '—');

function Fact({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" component="div">
        {label}
      </Typography>
      <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
    </Box>
  );
}

function CheckSummary({ result }: { result: CheckResult }): ReactElement {
  if (!result.ok) {
    return (
      <Alert severity="error">
        <AlertTitle>The check failed</AlertTitle>
        {result.error?.message ?? 'The host runner could not reach the remote.'}
      </Alert>
    );
  }
  const remote = result.remote;
  const behind = remote?.commitsBehind ?? 0;
  return (
    <Alert severity={behind > 0 ? 'info' : 'success'}>
      <AlertTitle>
        {remote === undefined
          ? 'Checked'
          : behind === 0
            ? `Up to date with ${remote.ref}`
            : `${behind} commit${behind === 1 ? '' : 's'} behind on ${remote.ref}`}
      </AlertTitle>
      <Stack spacing={1}>
        {remote && behind > 0 ? <Typography variant="body2">The remote is at {shortSha(remote.sha)}.</Typography> : null}
        {result.suggestedVersion ? (
          <Typography variant="body2">Suggested version: {result.suggestedVersion}</Typography>
        ) : null}
        {remote && remote.latestTags.length > 0 ? (
          <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <Typography variant="body2" sx={{ mr: 0.5 }}>
              Latest tags:
            </Typography>
            {remote.latestTags.map((tag) => (
              <Chip key={tag} size="small" label={tag} variant="outlined" />
            ))}
          </Stack>
        ) : null}
        <Typography variant="caption" color="text.secondary">
          Checked {when(result.checkedAt)}
        </Typography>
      </Stack>
    </Alert>
  );
}

function RunnerChip({ runner }: { runner: SoftwareUpdateStatus['runner'] }): ReactElement {
  if (runner.installed) {
    const info = runner.info;
    const user = info?.user;
    return (
      <>
        <Tooltip title={info ? `${info.cliName} ${info.cliVersion}, installed ${when(info.installedAt)}` : 'Installed'}>
          <Chip size="small" color="success" variant="outlined" label="Runner installed" />
        </Tooltip>
        {user ? (
          <Typography variant="caption" color="text.secondary">
            runs as {user}
          </Typography>
        ) : null}
      </>
    );
  }
  return <Chip size="small" color="warning" variant="outlined" label="Runner not installed" />;
}

/**
 * The Software update page.
 *
 * @param props - see {@link SoftwareUpdatePageProps}.
 * @returns the page.
 *
 * @example
 * ```tsx
 * <Route path="/admin/settings/software-update" element={<SoftwareUpdatePage />} />
 * ```
 *
 * @extensionPoint component
 * @stability experimental
 */
export function SoftwareUpdatePage({ slots, statusPollMs = 15_000, runPollMs, checkPollMs }: SoftwareUpdatePageProps = {}): ReactElement {
  useDisplayTimeZone();
  const viewer = usePlatformViewer();
  const canWrite = viewer.hasPermission(WRITE_PERMISSION);

  const { status, isLoading, error: statusError, refresh: refreshStatus } = useSoftwareUpdateStatus();
  const { form, error: formError } = useSoftwareUpdateForm();
  const [paging, setPaging] = useState({ page: 0, pageSize: HISTORY_PAGE_SIZE });
  const history = useSoftwareUpdateRuns({ page: paging.page + 1, pageSize: paging.pageSize });
  const check = useSoftwareUpdateCheck(checkPollMs === undefined ? {} : { pollMs: checkPollMs });
  const versionCheck = useSoftwareUpdateCheck({
    pollMs: checkPollMs ?? SOFTWARE_UPDATE_VERSION_CHECK_POLL_MS,
    timeoutMs: SOFTWARE_UPDATE_VERSION_CHECK_TIMEOUT_MS,
  });
  const actions = useSoftwareUpdateActions();

  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [dismissedRunId, setDismissedRunId] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ initial: SoftwareUpdateWizardInitial | null } | null>(null);

  const activeRun = status?.activeRun;
  const shownRunId = selectedRunId ?? (activeRun && activeRun.id !== dismissedRunId ? activeRun.id : null);
  const latestCheck = newerCheck(checkResult, status?.lastCheck ?? null);
  const ready = status !== null && status.configured && status.runner.installed;

  // Pick up a run started elsewhere (the CLI, an API client) while nothing is shown.
  useVisiblePolling(() => void refreshStatus(), shownRunId === null ? statusPollMs : 0);

  const runCheck = async () => {
    const result = await check.check();
    if (result) setCheckResult(result);
  };

  const checkVersion = async (input: SoftwareUpdateVersionCheckInput) => {
    const result = await versionCheck.check(input);
    if (result) setCheckResult(result);
    return result;
  };

  const openWizard = (initial: SoftwareUpdateWizardInitial | null = null) => {
    actions.reset();
    setWizard({ initial });
  };

  const submit = async (input: StartSoftwareUpdateInput) => {
    const started = await actions.start(input);
    if (!started) {
      // A refused version means the newest check changed: read it for the wizard.
      void refreshStatus();
      return;
    }
    setWizard(null);
    setDismissedRunId(null);
    setSelectedRunId(started.run.id);
    void refreshStatus();
    void history.refresh();
  };

  const rollBack = useCallback((plan: RollbackPlan) => {
    actions.reset();
    setWizard({ initial: { ref: plan.ref, options: { force: true }, title: 'Roll back' } });
  }, [actions]);

  const refreshHistory = history.refresh;
  const onFinished = useCallback(() => {
    void refreshStatus();
    void refreshHistory();
  }, [refreshStatus, refreshHistory]);

  const hideRun = () => {
    setDismissedRunId(shownRunId);
    setSelectedRunId(null);
  };

  const columns = useMemo<DataTableColumn<SoftwareUpdateRun>[]>(
    () => [
      {
        id: 'createdAt',
        label: 'Started',
        priority: 'primary',
        value: (row) => when(row.createdAt),
        render: (row) => (
          <Link component="button" type="button" variant="body2" onClick={() => setSelectedRunId(row.id)} sx={{ textAlign: 'left' }}>
            {when(row.createdAt)}
          </Link>
        ),
      },
      {
        id: 'status',
        label: 'Status',
        priority: 'primary',
        value: (row) => softwareUpdateStatusLabel(row.status),
        render: (row) => <RunStatusChip status={row.status} />,
      },
      {
        id: 'versions',
        label: 'From → to',
        priority: 'secondary',
        value: (row) =>
          `${softwareUpdateVersionText(row.fromVersion, row.fromSha)} → ${
            row.toVersion || row.toSha ? softwareUpdateVersionText(row.toVersion, row.toSha) : (row.ref ?? row.appVersion ?? '—')
          }`,
      },
      {
        id: 'requestedBy',
        label: 'Requested by',
        priority: 'detail',
        value: (row) => (row.requestedById ? `${row.requestedById.slice(0, 8)} (${row.credentialKind})` : 'Deleted user'),
      },
      {
        id: 'duration',
        label: 'Duration',
        priority: 'detail',
        value: (row) => (row.finishedAt ? formatSoftwareUpdateDuration(softwareUpdateRunDurationMs(row)) : '—'),
      },
    ],
    [],
  );

  const rowActions = useMemo<DataTableRowAction<SoftwareUpdateRun>[]>(
    () => [{ id: 'view', label: 'View run', icon: <VisibilityOutlinedIcon />, onClick: (row) => setSelectedRunId(row.id) }],
    [],
  );

  const deployed = status?.deployed;
  const cliName = status?.runner.info?.cliName ?? 'appctl';

  return (
    <Container maxWidth="lg">
      <Box sx={{ py: { xs: 2, sm: 4 } }}>
        <PageSlotsFrame
          slots={slots}
          headerProps={{
            title: SOFTWARE_UPDATE_PAGE_TITLE,
            description: SOFTWARE_UPDATE_PAGE_DESCRIPTION,
            readOnly: !canWrite,
            actions: null,
          }}
          header={
            <>
              <Typography variant="h4" component="h1" gutterBottom>
                {SOFTWARE_UPDATE_PAGE_TITLE}
                {canWrite ? null : ' (read-only)'}
              </Typography>
              <Typography color="text.secondary" sx={{ mb: 2 }}>
                {SOFTWARE_UPDATE_PAGE_DESCRIPTION}
              </Typography>
            </>
          }
        >
          <Stack spacing={2}>
            {statusError ? <Alert severity="error">{statusError}</Alert> : null}
            {formError ? <Alert severity="warning">{formError}</Alert> : null}
            {isLoading && status === null ? <LinearProgress aria-label="Loading" /> : null}

            {status !== null && !status.configured ? (
              <Alert severity="warning">
                <AlertTitle>Software update is not configured</AlertTitle>
                This deployment has no update spool or runner secret yet. Run the CLI’s <code>deploy update</code> once on the
                host to provision them; after that, updates can be started here.
              </Alert>
            ) : null}

            {status !== null && !status.runner.installed ? (
              <Alert severity="warning">
                <AlertTitle>The host update runner is not installed</AlertTitle>
                <Stack spacing={1}>
                  <Typography variant="body2">
                    The application cannot update itself from inside its container: a small runner on the host does the work.
                    Install it once on the server, from the deployment folder (for example /opt/infra/apps/&lt;app&gt;), as the
                    user who deploys:
                  </Typography>
                  <CopyableText
                    text={`sudo env "PATH=$PATH" ${cliName} deploy runner install`}
                    label="Copy the install command"
                  />
                  <Typography variant="caption" color="text.secondary">
                    <code>deploy install</code> and <code>deploy update</code> install it automatically when they can use sudo
                    without a password. Use your application’s own CLI name if it is not {cliName}.
                    {status.runner.problem ? ` ${status.runner.problem}` : ''}
                  </Typography>
                </Stack>
              </Alert>
            ) : null}

            {status !== null ? (
              <Card variant="outlined" component="section" aria-label="Current version">
                <CardContent>
                  <Stack spacing={2}>
                    <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                      <Typography variant="h6" component="h2" sx={{ mr: 1 }}>
                        Current version
                      </Typography>
                      <RunnerChip runner={status.runner} />
                    </Stack>
                    <Box
                      sx={{
                        display: 'grid',
                        gap: 2,
                        gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' },
                      }}
                    >
                      <Fact label="Version" value={deployed?.version ?? '—'} />
                      <Fact label="Commit" value={shortSha(deployed?.commitSha)} />
                      <Fact label="Ref" value={deployed?.ref ?? '—'} />
                      <Fact label="Deployed" value={when(deployed?.deployedAt)} />
                    </Box>
                    {canWrite ? (
                      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                        <Button
                          variant="outlined"
                          startIcon={<SyncIcon />}
                          onClick={() => void runCheck()}
                          disabled={!ready || check.checking}
                          sx={{ minHeight: 44 }}
                        >
                          {check.checking ? 'Checking…' : 'Check for updates'}
                        </Button>
                        <Button
                          variant="contained"
                          startIcon={<SystemUpdateAltOutlinedIcon />}
                          onClick={() => openWizard()}
                          disabled={!ready || form === null || activeRun !== undefined}
                          sx={{ minHeight: 44 }}
                        >
                          Update…
                        </Button>
                      </Stack>
                    ) : null}
                    {activeRun !== undefined && canWrite ? (
                      <Typography variant="body2" color="text.secondary">
                        An update is in progress; a new one can start once it ends.
                      </Typography>
                    ) : null}
                    {check.checking ? (
                      <Box>
                        <LinearProgress aria-label="Checking for updates" />
                        <Typography variant="caption" color="text.secondary">
                          The host runner is asking the remote…
                        </Typography>
                      </Box>
                    ) : null}
                    {check.error ? <Alert severity="error">{check.error}</Alert> : null}
                    {!check.checking && latestCheck ? <CheckSummary result={latestCheck} /> : null}
                  </Stack>
                </CardContent>
              </Card>
            ) : null}

            {shownRunId !== null ? (
              <SoftwareUpdateRunView
                key={shownRunId}
                runId={shownRunId}
                fallbackSteps={form?.steps ?? []}
                canWrite={canWrite}
                onRollback={rollBack}
                onFinished={onFinished}
                onClose={hideRun}
                {...(runPollMs === undefined ? {} : { pollIntervalMs: runPollMs })}
              />
            ) : null}

            <Card variant="outlined" component="section" aria-label="Update history">
              <CardContent>
                <Typography variant="h6" component="h2" gutterBottom>
                  History
                </Typography>
                {history.error ? (
                  <Alert severity="error" sx={{ mb: 2 }}>
                    {history.error}
                  </Alert>
                ) : null}
                <DataTable<SoftwareUpdateRun>
                  tableId="software-update-runs"
                  ariaLabel="Software update runs"
                  columns={columns}
                  rows={history.runs}
                  rowId={(row) => row.id}
                  loading={history.isLoading}
                  rowActions={rowActions}
                  pagination={{
                    page: paging.page,
                    pageSize: paging.pageSize,
                    total: history.total,
                    onPaginationChange: (next) => setPaging(next),
                  }}
                  emptyState={
                    <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                      No updates have been run from here yet.
                    </Typography>
                  }
                  disableExport
                />
              </CardContent>
            </Card>
          </Stack>

          {status !== null ? (
            <SoftwareUpdateWizard
              open={wizard !== null}
              form={form}
              backup={status.backup}
              trackedRef={deployed?.ref}
              deployedVersion={deployed?.version}
              lastCheck={latestCheck}
              checkVersion={checkVersion}
              initial={wizard?.initial ?? null}
              pending={actions.pending}
              error={actions.error}
              errorCode={actions.errorCode}
              onSubmit={(input) => void submit(input)}
              onClose={() => setWizard(null)}
            />
          ) : null}
        </PageSlotsFrame>
      </Box>
    </Container>
  );
}

export default SoftwareUpdatePage;
