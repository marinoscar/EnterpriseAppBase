/**
 * Settings → Personal access tokens (issue #67, epic #51).
 *
 * Two things this migration deletes rather than wraps:
 *
 *  - The `{isLoading ? <CircularProgress/> : ...}` ternary. `loading` is a
 *    prop; the table stays mounted across the refetch that follows every
 *    create and every revoke.
 *  - The bare `<Box sx={{ overflowX: 'auto' }}>` around the table. `DataTable`
 *    owns its own scroll container, and a second one nested outside it gives
 *    the page two independent horizontal scrollers over the same content.
 *
 * The outer `Card` / `CardContent` stays: it is the settings page's section
 * chrome, not table chrome, and it also hosts the "Create Token" button — a
 * table-level action with no row and no selection behind it.
 *
 * The list stays UNPAGINATED. `GET /api/pat` returns the caller's whole token
 * list in one response, so there is no server page to ask for; client-side
 * pagination would be legal (the page may slice what it already holds) but
 * would be chrome over a list that is a handful of rows for every real user.
 * Client-side FILTERING is not legal, which is why no column here declares
 * `filterable` — see `patColumns.tsx`.
 */

import type { ReactElement } from 'react';
import { useMemo, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import BlockIcon from '@mui/icons-material/Block';
import DeleteForeverIcon from '@mui/icons-material/DeleteForever';
import { IdentityTable as DataTable } from '../table.js';
import type { IdentityTableRowAction as DataTableRowAction } from '../../headless/index.js';
import { usePersonalAccessTokens } from '../../headless/index.js';
import { CreatePatDialog } from './CreatePatDialog.js';
import { PatTokenRevealDialog } from './PatTokenRevealDialog.js';
import type { PatCreatedResponse, PersonalAccessToken } from '../../headless/index.js';
import { TABLE_ID, buildPatColumns, getTokenStatus } from './patColumns.js';
import { useDisplayTimeZone } from '../../../core/index.js';

/**
 * The caller's personal access tokens: the list, create (the raw value is
 * shown once), revoke (an active token) and delete (a revoked or expired one,
 * permanently). The body of {@link UserTokensPage}.
 *
 * @returns the component.
 *
 * @stability stable
 */
export function PersonalAccessTokens(): ReactElement {
  const { tokens, isLoading, error, createToken, revokeToken, deleteToken } = usePersonalAccessTokens();

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [revealDialogOpen, setRevealDialogOpen] = useState(false);
  const [createdTokenValue, setCreatedTokenValue] = useState<string | null>(null);
  // The id of the row whose revoke or delete is in flight: that row's two
  // controls are disabled until the request settles.
  const [busy, setBusy] = useState<string | null>(null);

  // The date columns render in the display zone: rebuild on a zone change.
  const timeZone = useDisplayTimeZone();
  const columns = useMemo(() => buildPatColumns(), [timeZone]);

  const handleCreated = (response: PatCreatedResponse) => {
    setCreatedTokenValue(response.token);
    setRevealDialogOpen(true);
  };

  // Keyed on `busy` (a string id or null — a scalar) and the stable
  // `revokeToken` / `deleteToken` callbacks. Never on `tokens`: the hook
  // refetches after every revoke or delete and hands back brand-new objects.
  //
  // Both actions are on every row, so the row's shape does not change with its
  // status: Revoke is enabled only for an active token, Delete only for a
  // revoked or expired one (the API answers 409 for an active token).
  const rowActions = useMemo(
    () =>
      [
        {
          id: 'revoke',
          label: 'Revoke',
          icon: <BlockIcon fontSize="small" />,
          destructive: true,
          disabled: (token) => getTokenStatus(token) !== 'active' || busy === token.id,
          disabledReason: (token) =>
            getTokenStatus(token) !== 'active' ? 'Only an active token can be revoked' : undefined,
          confirm: {
            title: 'Revoke token?',
            description: (token) =>
              `"${token.name}" will stop working immediately. This cannot be undone.`,
            confirmLabel: 'Revoke',
          },
          onClick: (token) => {
            setBusy(token.id);
            void revokeToken(token.id)
              .catch(() => undefined) // the hook shows the error
              .finally(() => setBusy(null));
          },
        },
        {
          id: 'delete',
          label: 'Delete',
          icon: <DeleteForeverIcon fontSize="small" />,
          destructive: true,
          disabled: (token) => getTokenStatus(token) === 'active' || busy === token.id,
          disabledReason: (token) =>
            getTokenStatus(token) === 'active' ? 'Revoke the token before deleting it' : undefined,
          confirm: {
            title: 'Delete token?',
            description: (token) =>
              `"${token.name}" will be removed from your list permanently. This cannot be undone.`,
            confirmLabel: 'Delete',
          },
          onClick: (token) => {
            setBusy(token.id);
            void deleteToken(token.id)
              .catch(() => undefined) // the hook shows the error
              .finally(() => setBusy(null));
          },
        },
      ] satisfies DataTableRowAction<PersonalAccessToken>[],
    [busy, revokeToken, deleteToken],
  );

  return (
    <>
      <Card>
        <CardContent>
          {/* Stacked below sm (the button full width under the text), side by
              side from sm, wrapping when the text is long. */}
          <Box
            sx={{
              display: 'flex',
              flexDirection: { xs: 'column', sm: 'row' },
              flexWrap: { sm: 'wrap' },
              justifyContent: 'space-between',
              alignItems: { xs: 'stretch', sm: 'flex-start' },
              columnGap: 2,
              mb: 1,
            }}
          >
            <Box sx={{ minWidth: 0, flex: { sm: '1 1 240px' } }}>
              <Typography variant="h6" gutterBottom>
                Personal Access Tokens
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Create tokens to authenticate API requests without OAuth.
              </Typography>
            </Box>
            <Button
              variant="outlined"
              startIcon={<AddIcon />}
              onClick={() => setCreateDialogOpen(true)}
              size="small"
              sx={{ alignSelf: { xs: 'stretch', sm: 'flex-start' }, flexShrink: 0, mb: { xs: 2, sm: 0 } }}
            >
              Create Token
            </Button>
          </Box>

          {error && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}

          <DataTable<PersonalAccessToken>
            tableId={TABLE_ID}
            data-testid="settings-pats-table"
            ariaLabel="Personal access tokens"
            density="compact"
            columns={columns}
            rows={tokens}
            rowId={(token) => token.id}
            loading={isLoading}
            emptyState={
              <Typography variant="body2" color="text.secondary">
                No personal access tokens yet. Create one to get started.
              </Typography>
            }
            rowActions={rowActions}
            csvExport={{ filename: 'personal-access-tokens' }}
          />
        </CardContent>
      </Card>

      <CreatePatDialog
        open={createDialogOpen}
        onClose={() => setCreateDialogOpen(false)}
        onCreated={handleCreated}
        onCreate={createToken}
      />

      <PatTokenRevealDialog
        open={revealDialogOpen}
        onClose={() => {
          setRevealDialogOpen(false);
          setCreatedTokenValue(null);
        }}
        token={createdTokenValue}
      />
    </>
  );
}
