// =============================================================================
// SoftwareUpdateWizard (epic #1228, story #1233): the update form
// =============================================================================
//
// A Dialog with a three-step Stepper that mirrors the terminal UI of
// `deploy update`: Version (ref, app version, "Don't bump the version"),
// Options (a switch per `form.options`, plus "Back up the database first"),
// Review (a summary and the typed confirmation word). The form only collects:
// the API validates the body again and decides whether an update may start.
// =============================================================================

import {
  Alert,
  Box,
  Button,
  Checkbox,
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
  type BackupAvailability,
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
  /** Prefills, e.g. for a roll back. */
  initial?: SoftwareUpdateWizardInitial | null;
  /** True while the start request is in flight. */
  pending?: boolean;
  /** The API's refusal of the last start, shown inline. */
  error?: string | null;
  /** Called with the body to `POST /runs`. */
  onSubmit: (input: StartSoftwareUpdateInput) => void;
  /** Called to close. */
  onClose: () => void;
}

const STEPS = ['Version', 'Options', 'Review'] as const;

interface Draft {
  ref: string;
  appVersion: string;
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
  initial,
  pending = false,
  error = null,
  onSubmit,
  onClose,
}: SoftwareUpdateWizardProps): ReactElement {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(form, backup, initial));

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
  }, [open, initial, formLoaded]);

  const refError = softwareUpdateRefError(draft.ref);
  const versionError = draft.noVersionBump ? null : softwareUpdateVersionError(draft.appVersion);
  const versionValid = refError === null && versionError === null;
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

  const submit = () => {
    if (!confirmed || !versionValid || pending) return;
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

        {error ? (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        ) : null}

        {step === 0 ? (
          <Stack spacing={2}>
            <TextField
              label="Ref"
              value={draft.ref}
              onChange={(event) => set('ref', event.target.value)}
              placeholder={placeholder}
              error={refError !== null}
              helperText={refError ?? 'A branch, tag or commit. Leave empty to follow the tracked branch.'}
              fullWidth
              autoComplete="off"
              slotProps={{ htmlInput: { spellCheck: false } }}
            />
            <TextField
              label="App version"
              value={draft.appVersion}
              onChange={(event) => set('appVersion', event.target.value)}
              disabled={draft.noVersionBump}
              error={versionError !== null}
              helperText={versionError ?? 'The release version to record for this deployment.'}
              fullWidth
              autoComplete="off"
            />
            <FormControlLabel
              control={<Checkbox checked={draft.noVersionBump} onChange={(event) => set('noVersionBump', event.target.checked)} />}
              label="Don't bump the version"
            />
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
          <Button variant="contained" onClick={() => setStep(step + 1)} disabled={!versionValid} sx={{ minHeight: 44 }}>
            Next
          </Button>
        ) : (
          <Button variant="contained" onClick={submit} disabled={!confirmed || !versionValid || pending} sx={{ minHeight: 44 }}>
            {pending ? 'Starting…' : 'Start update'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
