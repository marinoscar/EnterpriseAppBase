// Small pieces the software update page shares (epic #1228, story #1233):
// the status chip, the step state icon and a copyable command or path.

import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import ErrorIcon from '@mui/icons-material/Error';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import RedoIcon from '@mui/icons-material/Redo';
import { Box, Chip, CircularProgress, IconButton, Tooltip } from '@mui/material';
import { useState, type ReactElement } from 'react';

import type { StepState } from '@marinoscar/platform-contract/software-update';

import { softwareUpdateStatusLabel, softwareUpdateStatusTone } from '../headless/index.js';

/** A run status as a chip. */
export function RunStatusChip({ status }: { status: string }): ReactElement {
  return <Chip size="small" label={softwareUpdateStatusLabel(status)} color={softwareUpdateStatusTone(status)} variant="outlined" />;
}

const STEP_STATE_LABELS: Readonly<Record<string, string>> = {
  pending: 'Pending',
  running: 'Running',
  ok: 'Done',
  skipped: 'Skipped',
  failed: 'Failed',
};

/** The words for a step state (its icon's accessible name). */
export function stepStateLabel(state: StepState | string): string {
  return STEP_STATE_LABELS[state] ?? state;
}

/** A step state as an icon with an accessible name. */
export function StepStateIcon({ state }: { state: StepState | string }): ReactElement {
  const label = stepStateLabel(state);
  const common = { fontSize: 'small' as const, titleAccess: label };
  switch (state) {
    case 'running':
      return <CircularProgress size={18} aria-label={label} role="img" />;
    case 'ok':
      return <CheckCircleIcon color="success" {...common} />;
    case 'skipped':
      return <RedoIcon color="disabled" {...common} />;
    case 'failed':
      return <ErrorIcon color="error" {...common} />;
    default:
      return <RadioButtonUncheckedIcon color="disabled" {...common} />;
  }
}

/** A monospace value with a copy button. */
export function CopyableText({ text, label }: { text: string; label: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1.5,
        py: 0.5,
        borderRadius: 1,
        bgcolor: 'action.hover',
        maxWidth: '100%',
      }}
    >
      <Box component="code" sx={{ fontFamily: 'monospace', fontSize: '0.875rem', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {text}
      </Box>
      <Tooltip title={copied ? 'Copied' : 'Copy'}>
        <IconButton size="small" aria-label={label} onClick={() => void copy()}>
          <ContentCopyIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}
