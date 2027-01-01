// =============================================================================
// SoftwareUpdateWizard (epic #1228, story #1233): the update form
// =============================================================================
//
// A Dialog with a three-step Stepper that mirrors the terminal UI of
// `deploy update`: Version (ref, app version, "Don't bump the version"),
// Options (a switch per `form.options`, plus "Back up the database first"),
// Review (a summary and the typed confirmation word). The form only collects:
// the API validates the body again and decides whether an update may start.
//
// The version is judged on the first step (#1260): while typing, against what
// is already known, and on Next against a check of the chosen ref, so a number
// that is already taken is not found out minutes into the update.
// =============================================================================

import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormHelperText,
  List,
  ListItem,
  ListItemText,
  Stack,
  Step,
  StepLabel,
  Stepper,
  Switch,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';

import {
  SOFTWARE_UPDATE_CONFIRMATION,
  compareReleaseVersions,
  nextReleaseVersion,
  releaseVersionFloor,
  type BackupAvailability,
  type CheckResult,
  type SoftwareUpdateForm,
  type StartSoftwareUpdateInput,
  type UpdateOptionsInput,
} from '@marinoscar/platform-contract/software-update';

import { softwareUpdateRefError, softwareUpdateVersionError } from '../headless/index.js';

/**
 * What the wizard opens with, e.g. a roll back's ref and `force`.
 *
 * @stability experimental
 */
export interface SoftwareUpdateWizardInitial {
  /** The ref to prefill. */
  ref?: string;
  /** Switches to turn on, by option id. */
  options?: Readonly<Record<string, boolean>>;
  /** The dialog title. Default "Update the application". */
  title?: string;
}

/**
 * What the wizard asks its `checkVersion` for.
 *
 * @stability experimental
 */
export interface SoftwareUpdateVersionCheckInput {
  /** The chosen ref; absent for the tracked one. */
  ref?: string | undefined;
  /** Aborted when the person closes the wizard or edits the step. */
  signal: AbortSignal;
}

/**
 * Props of {@link SoftwareUpdateWizard}.
 *
 * @stability experimental
 */
export interface SoftwareUpdateWizardProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** The defaults, switches and confirmation word (`GET /form`). */
  form: SoftwareUpdateForm | null;
  /** Whether a backup can be taken first (`status.backup`). */
  backup: BackupAvailability;
  /** The ref the deployment tracks, shown as the ref field's placeholder. */
  trackedRef?: string | undefined;
  /** The release version the deployment runs (`status.deployed.version`): a new one must be above it. */
  deployedVersion?: string | undefined;
  /** The newest check (`status.lastCheck`); used when it looked at the chosen ref. */
  lastCheck?: CheckResult | null | undefined;
  /**
   * Checks the chosen ref on Next from the Version step, e.g. `useSoftwareUpdateCheck().check`.
   * Null (or a rejection) means no answer and never blocks. Omitted, the version
   * is judged by `deployedVersion` and `lastCheck` alone.
   */
  checkVersion?: ((input: SoftwareUpdateVersionCheckInput) => Promise<CheckResult | null>) | undefined;
  /** Prefills, e.g. for a roll back. */
  initial?: SoftwareUpdateWizardInitial | null;
  /** True while the start request is in flight. */
  pending?: boolean;
  /** The API's refusal of the last start, shown inline. */
  error?: string | null;
  /** That refusal's code: `SOFTWARE_UPDATE_VERSION_NOT_NEWER` shows `error` on the version field instead. */
  errorCode?: string | null;
  /** Called with the body to `POST /runs`. */
  onSubmit: (input: StartSoftwareUpdateInput) => void;
  /** Called to close. */
  onClose: () => void;
}

const STEPS = ['Version', 'Options', 'Review'] as const;

/** How old a check may be and still be used instead of asking again. */
const CHECK_REUSE_MS = 60_000;
const VERSION_NOT_NEWER = 'SOFTWARE_UPDATE_VERSION_NOT_NEWER';

interface Draft {
  ref: string;
  appVersion: string;
  /** False while `appVersion` is a suggestion, which a fresher one may replace. */
  versionEdited: boolean;
  noVersionBump: boolean;
  options: Record<string, boolean>;
  backupFirst: boolean;
  confirmation: string;
}

function initialDraft(form: SoftwareUpdateForm | null, backup: BackupAvailability, initial: SoftwareUpdateWizardInitial | null | undefined): Draft {
  const options: Record<string, boolean> = {};
  for (const option of form?.options ?? []) options[option.option] = option.default;
  for (const [id, on] of Object.entries(initial?.options ?? {})) options[id] = on;
  return {
    ref: initial?.ref ?? '',
    appVersion: form?.defaults.appVersion ?? '',
    versionEdited: false,
    noVersionBump: false,
    options,
    backupFirst: backup.available ? (form?.defaults.backupFirst ?? true) : false,
    confirmation: '',
  };
}

/**
 * Builds the start body from the wizard's values: an empty ref or version is
 * left out, and only the switches that are on are sent.
 *
 * @param draft - the wizard's values.
 * @returns the body of `POST /runs`.
 */
function toInput(draft: Draft): StartSoftwareUpdateInput {
  const ref = draft.ref.trim();
  const appVersion = draft.appVersion.trim();
  const options: Record<string, boolean> = {};
  for (const [id, on] of Object.entries(draft.options)) if (on) options[id] = true;
  return {
    confirmation: SOFTWARE_UPDATE_CONFIRMATION,
    ...(ref ? { ref } : {}),
    ...(draft.noVersionBump ? { noVersionBump: true } : appVersion ? { appVersion } : {}),
    options: options as UpdateOptionsInput,
    backupFirst: draft.backupFirst,
  };
}

/** What is known about the versions around a new release. */
interface KnownVersions {
  /** What a new version must be above. */
  floor: string | undefined;
  /** A version above it. */
  suggested: string | undefined;
}

function knownVersions(check: CheckResult | null, deployedVersion: string | undefined): KnownVersions {
  const floor = releaseVersionFloor(check?.versionFloor, deployedVersion);
  // Without a floor the check comes from an older runner, whose suggestion can be stale.
  const fromCheck = check?.versionFloor ? check.suggestedVersion : undefined;
  if (fromCheck && softwareUpdateVersionError(fromCheck, floor) === null) return { floor, suggested: fromCheck };
  return { floor, suggested: floor === undefined ? undefined : nextReleaseVersion(floor) };
}

function newest(checks: readonly CheckResult[]): CheckResult | null {
  return checks.reduce<CheckResult | null>(
    (best, check) => (best === null || Date.parse(check.checkedAt) > Date.parse(best.checkedAt) ? check : best),
    null,
  );
}

function majorOf(version: string): number {
  return Number(version.trim().split('.')[0]);
}

/**
 * The update wizard.
 *
 * @param props - see {@link SoftwareUpdateWizardProps}.
 * @returns the dialog.
 *
 * @example
 * ```tsx
 * <SoftwareUpdateWizard open form={form} backup={status.backup} onSubmit={start} onClose={close} />
 * ```
 *
 * @extensionPoint component
 * @stability experimental
 */
export function SoftwareUpdateWizard({
  open,
  form,
  backup,
  trackedRef,
  deployedVersion,
  lastCheck,
  checkVersion,
  initial,
  pending = false,
  error = null,
  errorCode = null,
  onSubmit,
  onClose,
}: SoftwareUpdateWizardProps): ReactElement {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(form, backup, initial));
  const [checking, setChecking] = useState(false);
  // The last good answer to a check of our own, with the ref it was asked for.
  const [answer, setAnswer] = useState<{ ref: string; result: CheckResult; at: number } | null>(null);
  const [unknownRef, setUnknownRef] = useState<string | null>(null);
  const [rejected, setRejected] = useState<{ ref: string; version: string; message: string } | null>(null);
  const [unverified, setUnverified] = useState(false);
  const running = useRef<AbortController | null>(null);
  const refInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);

  // A fresh form every time the dialog opens (or what it opens with changes).
  // The form and backup are read through a ref: the page re-reads the status
  // on its own, and a new object must not wipe what is being typed.
  const latest = useRef({ form, backup });
  latest.current = { form, backup };
  const formLoaded = form !== null;
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setDraft(initialDraft(latest.current.form, latest.current.backup, initial));
    setChecking(false);
    setAnswer(null);
    setUnknownRef(null);
    setRejected(null);
    setUnverified(false);
    // Closing (or unmounting) ends a check that is still being waited for.
    return () => {
      running.current?.abort();
      running.current = null;
    };
  }, [open, initial, formLoaded]);

  const typedRef = draft.ref.trim();
  const typedVersion = draft.appVersion.trim();
  const chosenRef = typedRef || trackedRef || form?.defaults.ref || '';

  // The published version moved since the check: back to the field it is about.
  const versionRefused = error !== null && errorCode === VERSION_NOT_NEWER;
  const submitted = useRef({ ref: chosenRef, version: typedVersion });
  submitted.current = { ref: chosenRef, version: typedVersion };
  useEffect(() => {
    if (!versionRefused || error === null) return;
    setStep(0);
    setRejected({ ...submitted.current, message: error });
  }, [versionRefused, error]);
  useEffect(() => {
    if (rejected !== null) versionInput.current?.focus();
  }, [rejected]);

  const lastCheckMatches = lastCheck?.ok === true && chosenRef !== '' && lastCheck.remote?.ref === chosenRef;
  const known = knownVersions(
    newest([
      ...(answer !== null && answer.ref === chosenRef ? [answer.result] : []),
      ...(lastCheck && lastCheckMatches ? [lastCheck] : []),
    ]),
    deployedVersion,
  );

  const badRef = softwareUpdateRefError(draft.ref);
  const refError =
    badRef ?? (unknownRef !== null && unknownRef === chosenRef ? `${unknownRef} was not found in the repository.` : null);
  // A suggestion that went stale is replaced on Next, not reported as a mistake.
  const versionProblem =
    draft.noVersionBump || !draft.versionEdited
      ? null
      : softwareUpdateVersionError(typedVersion, known.floor, known.suggested);
  const refusedVersion =
    !draft.noVersionBump && rejected !== null && rejected.ref === chosenRef && rejected.version === typedVersion
      ? rejected.message
      : null;
  const versionError = versionProblem ?? refusedVersion;
  // After the API's refusal what is known here can be behind: never offer a lower number than it refused.
  const offered =
    known.suggested !== undefined &&
    (versionProblem !== null || (refusedVersion !== null && compareReleaseVersions(known.suggested, typedVersion) > 0))
      ? known.suggested
      : null;
  const newMajor =
    !draft.noVersionBump &&
    versionError === null &&
    typedVersion !== '' &&
    known.floor !== undefined &&
    majorOf(typedVersion) > majorOf(known.floor);
  const versionValid = badRef === null && versionProblem === null;
  const confirmationWord = form?.confirmation ?? SOFTWARE_UPDATE_CONFIRMATION;
  const confirmed = draft.confirmation === confirmationWord;
  const placeholder = trackedRef ?? form?.defaults.ref;

  const summary = useMemo(() => {
    const on = (form?.options ?? []).filter((option) => draft.options[option.option]).map((option) => option.label);
    return [
      { label: 'Ref', value: draft.ref.trim() || `The tracked branch${placeholder ? ` (${placeholder})` : ''}` },
      {
        label: 'App version',
        value: draft.noVersionBump ? 'Unchanged (no version bump)' : draft.appVersion.trim() || 'The CLI’s suggestion',
      },
      { label: 'Options', value: on.length > 0 ? on.join(', ') : 'None' },
      { label: 'Database backup first', value: draft.backupFirst ? 'Yes' : 'No' },
    ];
  }, [draft, form, placeholder]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((previous) => ({ ...previous, [key]: value }));

  /** An edit on the Version step: a check of the old values no longer matters. */
  const edit = (change: Partial<Draft>) => {
    running.current?.abort();
    running.current = null;
    setChecking(false);
    setUnknownRef(null);
    setDraft((previous) => ({ ...previous, ...change }));
  };

  const takeSuggestion = (version: string) => {
    edit({ appVersion: version, versionEdited: false });
    versionInput.current?.focus();
  };

  /** A check of the chosen ref from the last minute, unless the API has just contradicted it. */
  const recentCheck = (): CheckResult | null => {
    if (rejected !== null) return null;
    if (answer !== null && answer.ref === chosenRef && Date.now() - answer.at <= CHECK_REUSE_MS) return answer.result;
    if (!lastCheck || !lastCheckMatches) return null;
    return Math.abs(Date.now() - Date.parse(lastCheck.checkedAt)) <= CHECK_REUSE_MS ? lastCheck : null;
  };

  const leaveVersionStep = async () => {
    if (checking || !versionValid) return;
    if (draft.noVersionBump) {
      setUnverified(false);
      setStep(1);
      return;
    }

    let result = recentCheck();
    if (result === null && checkVersion) {
      const controller = new AbortController();
      running.current = controller;
      setChecking(true);
      setUnknownRef(null);
      result = await checkVersion({ ...(typedRef ? { ref: typedRef } : {}), signal: controller.signal }).catch(() => null);
      if (controller.signal.aborted) return;
      running.current = null;
      setChecking(false);
      if (result?.ok) setAnswer({ ref: chosenRef, result, at: Date.now() });
      if (result?.ok === false && result.error?.code === 'UNKNOWN_REF') {
        setUnknownRef(chosenRef);
        refInput.current?.focus();
        return;
      }
    }

    const good = result?.ok ? result : null;
    const fresh = knownVersions(good, deployedVersion);
    const problem = softwareUpdateVersionError(typedVersion, fresh.floor);
    if (draft.versionEdited) {
      if (problem !== null) {
        versionInput.current?.focus();
        return;
      }
    } else if (typedVersion !== '' && fresh.suggested !== undefined && (good?.versionFloor || problem !== null)) {
      set('appVersion', fresh.suggested);
    }
    setRejected(null);
    setUnverified(!good?.versionFloor);
    setStep(1);
  };

  const next = () => {
    if (step === 0) void leaveVersionStep();
    else setStep(step + 1);
  };

  const submit = () => {
    if (!confirmed || pending) return;
    onSubmit(toInput(draft));
  };

  return (
    <Dialog
      open={open}
      onClose={pending ? undefined : onClose}
      fullScreen={fullScreen}
      fullWidth
      maxWidth="sm"
      aria-labelledby="software-update-wizard-title"
    >
      <DialogTitle id="software-update-wizard-title">{initial?.title ?? 'Update the application'}</DialogTitle>
      <DialogContent dividers>
        <Stepper activeStep={step} alternativeLabel sx={{ mb: 3 }}>
          {STEPS.map((label) => (
            <Step key={label}>
              <StepLabel>{label}</StepLabel>
            </Step>
          ))}
        </Stepper>

        {error && !versionRefused ? (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        ) : null}

        {step === 0 ? (
          <Stack spacing={2}>
            <TextField
              label="Ref"
              value={draft.ref}
              onChange={(event) => edit({ ref: event.target.value })}
              inputRef={refInput}
              placeholder={placeholder}
              error={refError !== null}
              helperText={refError ?? 'A branch, tag or commit. Leave empty to follow the tracked branch.'}
              fullWidth
              autoComplete="off"
              slotProps={{ htmlInput: { spellCheck: false } }}
            />
            <Box>
              <TextField
                label="App version"
                value={draft.appVersion}
                onChange={(event) => edit({ appVersion: event.target.value, versionEdited: true })}
                inputRef={versionInput}
                disabled={draft.noVersionBump}
                error={versionError !== null}
                helperText={
                  versionError ??
                  (newMajor ? 'This is a new major version.' : 'The release version to record for this deployment.')
                }
                fullWidth
                autoComplete="off"
              />
              {offered !== null ? (
                <Button size="small" onClick={() => takeSuggestion(offered)} sx={{ mt: 0.5, minHeight: 44 }}>
                  Use {offered}
                </Button>
              ) : null}
            </Box>
            <FormControlLabel
              control={<Checkbox checked={draft.noVersionBump} onChange={(event) => edit({ noVersionBump: event.target.checked })} />}
              label="Don't bump the version"
            />
            <Typography variant="body2" color="text.secondary" role="status">
              {checking ? 'Checking this version…' : ''}
            </Typography>
          </Stack>
        ) : null}

        {step === 1 ? (
          <Stack spacing={1.5}>
            {(form?.options ?? []).map((option) => (
              <Box key={option.option}>
                <FormControlLabel
                  control={
                    <Switch
                      checked={draft.options[option.option] === true}
                      onChange={(event) => set('options', { ...draft.options, [option.option]: event.target.checked })}
                    />
                  }
                  label={option.label}
                />
                <FormHelperText sx={{ mt: -0.5, ml: 6 }}>
                  {option.help} <Box component="code" sx={{ fontSize: '0.75rem' }}>{option.flag}</Box>
                </FormHelperText>
              </Box>
            ))}
            <Box>
              <FormControlLabel
                control={
                  <Switch
                    checked={draft.backupFirst}
                    disabled={!backup.available}
                    onChange={(event) => set('backupFirst', event.target.checked)}
                  />
                }
                label="Back up the database first"
              />
              <FormHelperText sx={{ mt: -0.5, ml: 6 }}>
                {backup.available
                  ? 'Takes a database backup before anything on the host changes; the update starts only if it succeeds.'
                  : (backup.reason ?? 'A backup cannot be taken on this deployment.')}
              </FormHelperText>
            </Box>
          </Stack>
        ) : null}

        {step === 2 ? (
          <Stack spacing={2}>
            <List dense disablePadding>
              {summary.map((row) => (
                <ListItem key={row.label} disableGutters>
                  <ListItemText primary={row.value} secondary={row.label} slotProps={{ primary: { sx: { overflowWrap: 'anywhere' } } }} />
                </ListItem>
              ))}
            </List>
            {unverified && !draft.noVersionBump ? (
              <Alert severity="info">
                The version could not be checked in advance. If it is already taken, the update will fail.
              </Alert>
            ) : null}
            <Typography variant="body2" color="text.secondary">
              The update runs on the host. The application restarts partway through; this page reconnects by itself.
            </Typography>
            <TextField
              label={`Type ${confirmationWord} to confirm`}
              value={draft.confirmation}
              onChange={(event) => set('confirmation', event.target.value)}
              fullWidth
              autoComplete="off"
              onKeyDown={(event) => {
                if (event.key === 'Enter') submit();
              }}
            />
          </Stack>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={pending} sx={{ minHeight: 44 }}>
          Cancel
        </Button>
        {step > 0 ? (
          <Button onClick={() => setStep(step - 1)} disabled={pending} sx={{ minHeight: 44 }}>
            Back
          </Button>
        ) : null}
        {step < STEPS.length - 1 ? (
          // Busy, not disabled: a disabled button would drop the keyboard focus.
          <Button
            variant="contained"
            onClick={next}
            disabled={step === 0 && !versionValid}
            aria-disabled={checking || undefined}
            aria-busy={checking || undefined}
            startIcon={checking ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
            sx={{ minHeight: 44 }}
          >
            {checking ? 'Checking…' : 'Next'}
          </Button>
        ) : (
          <Button variant="contained" onClick={submit} disabled={!confirmed || pending} sx={{ minHeight: 44 }}>
            {pending ? 'Starting…' : 'Start update'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
