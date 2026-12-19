// =============================================================================
// SoftwareUpdateRunView (epic #1228, story #1233): one run's progress and result
// =============================================================================
//
// While the run is active: its status, the elapsed time, a progress bar over
// the steps, the step list with state icons, durations and details, the
// current progress line and a live log, read every 2 seconds. The API
// container restarts partway through an update; while requests fail the way a
// restarting server does, a banner says so and the view keeps reconnecting.
// Once the run has ended: the result (from and to, or the error in words) and,
// for a failure with a roll-back plan, "Roll back".
// =============================================================================

import CloseIcon from '@mui/icons-material/Close';
import ReplayIcon from '@mui/icons-material/Replay';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  LinearProgress,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import type { RollbackPlan, SoftwareUpdateRun, UpdateStepInfo } from '@marinoscar/platform-contract/software-update';

import {
  formatSoftwareUpdateDuration,
  isSoftwareUpdateRunActive,
  softwareUpdateLogLine,
  softwareUpdateProgress,
  softwareUpdateRunDurationMs,
  softwareUpdateRunErrorText,
  softwareUpdateSteps,
  softwareUpdateVersionText,
  useSoftwareUpdateActions,
  useSoftwareUpdateRunProgress,
  type SoftwareUpdateApi,
} from '../headless/index.js';
import { useVisiblePolling } from '../internal/use-visible-polling.js';
import { CopyableText, RunStatusChip, StepStateIcon, stepStateLabel } from './parts.js';

/**
 * Props of {@link SoftwareUpdateRunView}.
 *
 * @stability experimental
 */
export interface SoftwareUpdateRunViewProps {
  /** The run to show. */
  runId: string;
  /** The built-in steps, drawn as pending until the runner reports its own. */
  fallbackSteps?: readonly UpdateStepInfo[];
  /** Whether the viewer holds `software_update:write` (Cancel, Roll back). */
  canWrite: boolean;
  /** Called with the run's roll-back plan when "Roll back" is pressed. */
  onRollback?: (plan: RollbackPlan) => void;
  /** Called once when the run has ended and every event was read. */
  onFinished?: (run: SoftwareUpdateRun) => void;
  /** Called by the close button (shown only for an ended run). */
  onClose?: () => void;
  /** The poll period. Default 2 s; tests pass a shorter one. */
  pollIntervalMs?: number;
  /** A client to use instead of the host's. */
  api?: SoftwareUpdateApi;
}

function ResultSummary({
  run,
  canWrite,
  onRollback,
}: {
  run: SoftwareUpdateRun;
  canWrite: boolean;
  onRollback?: ((plan: RollbackPlan) => void) | undefined;
}): ReactElement | null {
  const duration = formatSoftwareUpdateDuration(softwareUpdateRunDurationMs(run));
  if (run.status === 'succeeded') {
    const from = softwareUpdateVersionText(run.fromVersion, run.fromSha);
    const to = softwareUpdateVersionText(run.toVersion, run.toSha);
    return (
      <Alert severity="success">
        <AlertTitle>{run.changed === false ? 'Already up to date' : `Updated from ${from} to ${to}`}</AlertTitle>
        <Stack spacing={1}>
          <Typography variant="body2">
            {run.changed === false ? `Nothing moved; the deployment stays on ${to}. ` : ''}Took {duration}.
          </Typography>
          {run.journalPath ? (
            <Box>
              <Typography variant="caption" color="text.secondary">
                Journal on the host
              </Typography>
              <CopyableText text={run.journalPath} label="Copy the journal path" />
            </Box>
          ) : null}
        </Stack>
      </Alert>
    );
  }
  const explanation = softwareUpdateRunErrorText(run);
  if (explanation === null) return null;
  return (
    <Alert
      severity={run.status === 'cancelled' ? 'info' : 'error'}
      action={
        run.rollback && canWrite && onRollback ? (
          <Button color="inherit" size="small" startIcon={<ReplayIcon />} onClick={() => onRollback(run.rollback!)} sx={{ minHeight: 36 }}>
            Roll back
          </Button>
        ) : undefined
      }
    >
      <AlertTitle>
        {run.status === 'cancelled' ? 'Update cancelled' : run.status === 'lost' ? 'Lost track of the update' : 'Update failed'}
      </AlertTitle>
      <Stack spacing={1}>
        <Typography variant="body2">{explanation}</Typography>
        {run.lastError?.code ? (
          <Typography variant="caption" color="text.secondary">
            Code: {run.lastError.code}
          </Typography>
        ) : null}
        {run.rollback ? (
          <Typography variant="body2">
            Rolling back redeploys the previous revision ({run.rollback.ref.slice(0, 7)}) with a forced rebuild.
          </Typography>
        ) : null}
        {run.journalPath ? <CopyableText text={run.journalPath} label="Copy the journal path" /> : null}
      </Stack>
    </Alert>
  );
}

/**
 * One run: live progress while it is active, the result once it ended.
 *
 * @param props - see {@link SoftwareUpdateRunViewProps}.
 * @returns the card.
 *
 * @example
 * ```tsx
 * <SoftwareUpdateRunView runId={run.id} fallbackSteps={form.steps} canWrite onRollback={openWizard} />
 * ```
 *
 * @extensionPoint component
 * @stability experimental
 */
export function SoftwareUpdateRunView({
  runId,
  fallbackSteps = [],
  canWrite,
  onRollback,
  onFinished,
  onClose,
  pollIntervalMs,
  api,
}: SoftwareUpdateRunViewProps): ReactElement {
  const progress = useSoftwareUpdateRunProgress(runId, {
    ...(pollIntervalMs === undefined ? {} : { intervalMs: pollIntervalMs }),
    ...(api ? { api } : {}),
  });
  const actions = useSoftwareUpdateActions(api ? { api } : {});
  const [confirmCancel, setConfirmCancel] = useState(false);
  const { run, events, reconnecting, error, finished } = progress;
  const active = run !== null && isSoftwareUpdateRunActive(run.status);

  // The elapsed time moves while the run is active.
  const [now, setNow] = useState(() => Date.now());
  useVisiblePolling(() => setNow(Date.now()), active ? 1000 : 0);

  const steps = useMemo(() => softwareUpdateSteps(run, fallbackSteps), [run, fallbackSteps]);
  const { done, total, percent } = softwareUpdateProgress(steps);
  const lines = useMemo(
    () =>
      events
        .map((event) => ({ seq: event.seq, line: softwareUpdateLogLine(event) }))
        .filter((entry): entry is { seq: number; line: string } => entry.line !== null),
    [events],
  );

  // Keep the log scrolled to its end as lines arrive.
  const logRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [lines.length]);

  const finishedRef = useRef<string | null>(null);
  useEffect(() => {
    if (finished && run && finishedRef.current !== run.id) {
      finishedRef.current = run.id;
      onFinished?.(run);
    }
  }, [finished, run, onFinished]);

  const cancel = async () => {
    const updated = await actions.cancel(runId);
    setConfirmCancel(false);
    if (updated) await progress.refresh();
  };

  return (
    <Card variant="outlined" component="section" aria-label="Update progress">
      <CardContent>
        <Stack spacing={2}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="h6" component="h2" sx={{ mr: 1 }}>
              {active ? 'Update in progress' : 'Update'}
            </Typography>
            {run ? <RunStatusChip status={run.status} /> : null}
            {run ? (
              <Typography variant="body2" color="text.secondary">
                {active ? 'Elapsed' : 'Duration'} {formatSoftwareUpdateDuration(softwareUpdateRunDurationMs(run, now))}
              </Typography>
            ) : null}
            <Box sx={{ flex: 1 }} />
            {active && canWrite ? (
              <Button color="error" variant="outlined" onClick={() => setConfirmCancel(true)} disabled={actions.pending} sx={{ minHeight: 44 }}>
                Cancel update
              </Button>
            ) : null}
            {!active && onClose ? (
              <Tooltip title="Hide">
                <IconButton aria-label="Hide this run" onClick={onClose}>
                  <CloseIcon />
                </IconButton>
              </Tooltip>
            ) : null}
          </Stack>

          {reconnecting ? (
            <Alert severity="info" role="status">
              The server is restarting as part of the update — reconnecting…
            </Alert>
          ) : null}
          {error ? <Alert severity="error">{error}</Alert> : null}
          {actions.error ? (
            <Alert severity="error" onClose={actions.reset}>
              {actions.error}
            </Alert>
          ) : null}

          {run === null && !error ? <LinearProgress aria-label="Loading the run" /> : null}

          {run !== null ? (
            <>
              <Box>
                <LinearProgress
                  variant="determinate"
                  value={percent}
                  color={run.status === 'failed' || run.status === 'lost' ? 'error' : run.status === 'succeeded' ? 'success' : 'primary'}
                  aria-label={`${done} of ${total} steps finished`}
                  sx={{ height: 8, borderRadius: 4 }}
                />
                <Typography variant="caption" color="text.secondary">
                  {done} of {total} steps
                </Typography>
              </Box>
              {active && run.progress ? (
                <Typography variant="body2" aria-live="polite">
                  {run.progress}
                </Typography>
              ) : null}
              {!active ? <ResultSummary run={run} canWrite={canWrite} onRollback={onRollback} /> : null}
            </>
          ) : null}

          <List dense disablePadding aria-label="Update steps">
            {steps.map((step) => (
              <ListItem key={step.id} disableGutters data-step-state={step.state}>
                <ListItemIcon sx={{ minWidth: 32 }}>
                  <StepStateIcon state={step.state} />
                </ListItemIcon>
                <ListItemText
                  primary={step.title}
                  secondary={[
                    stepStateLabel(step.state),
                    step.durationMs === undefined ? null : formatSoftwareUpdateDuration(step.durationMs),
                    step.detail ?? null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  slotProps={{
                    primary: { sx: { fontWeight: step.state === 'running' ? 600 : 400 } },
                    secondary: { sx: { overflowWrap: 'anywhere' } },
                  }}
                />
              </ListItem>
            ))}
          </List>

          <Box>
            <Typography variant="subtitle2" component="h3" gutterBottom>
              Log
            </Typography>
            <Box
              ref={logRef}
              role="log"
              aria-label="Update log"
              sx={{
                fontFamily: 'monospace',
                fontSize: '0.75rem',
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                bgcolor: 'action.hover',
                borderRadius: 1,
                p: 1.5,
                maxHeight: 280,
                minHeight: 80,
                overflowY: 'auto',
              }}
            >
              {lines.length === 0 ? (
                <Typography variant="caption" color="text.secondary">
                  {active ? 'Waiting for output…' : 'No output was recorded.'}
                </Typography>
              ) : (
                lines.map((entry, index) => <div key={`${entry.seq}-${index}`}>{entry.line}</div>)
              )}
            </Box>
          </Box>
        </Stack>
      </CardContent>

      <Dialog open={confirmCancel} onClose={() => setConfirmCancel(false)} aria-labelledby="software-update-cancel-title">
        <DialogTitle id="software-update-cancel-title">Cancel this update?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Before the host runner has started, the update is simply dropped. Once it is running, the host runner aborts it
            within a few seconds, which can leave the deployment between versions; a roll back returns it.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmCancel(false)} disabled={actions.pending} sx={{ minHeight: 44 }}>
            Keep updating
          </Button>
          <Button color="error" variant="contained" onClick={() => void cancel()} disabled={actions.pending} sx={{ minHeight: 44 }}>
            Cancel update
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
