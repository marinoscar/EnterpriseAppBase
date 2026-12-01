// The table the identity lists render through (issue #727): the app's table
// from the identity adapters when it handed one in (the reference app's
// responsive `DataTable`), else a plain MUI list with paging, the quick
// search and the row actions. Slice-internal.
//
// The fallback is responsive (issue #1225): an app that hands no table (a
// host without the packaged `DataTable`) used to get a six-column table that
// overflowed a phone. Below `sm` (600px, the platform's one boundary; never
// `md`) it draws one card per row, the first column as the card's title and
// the others as label/value lines, with the row actions as labelled buttons
// that wrap. At `sm` and up it keeps the table, inside a horizontal scroller
// so a tablet does not overflow the page either. Row actions honour
// `confirm` (one dialog per table) and are named after their row
// ("Revoke for ci-token"), the same contract as the packaged `DataTable`.

import { useId, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';

import { useIdentityWebAdapters } from '../headless/index.js';
import type { IdentityDataTableProps, IdentityTableColumn, IdentityTableRowAction } from '../headless/index.js';

/** The app's table, or the fallback. */
export function IdentityTable<Row>(props: IdentityDataTableProps<Row>): ReactElement | null {
  const { DataTable } = useIdentityWebAdapters();
  if (DataTable) return <DataTable<Row> {...props} />;
  return <FallbackTable<Row> {...props} />;
}

/** A cell's content: the column's `render`, else its plain value. */
function cellContent<Row>(column: IdentityTableColumn<Row>, row: Row): ReactNode {
  if (column.render) return column.render(row);
  const value = column.value?.(row);
  return value === null || value === undefined || value === '' ? '—' : value;
}

/**
 * The row's accessible name: the first `primary` column's plain value, else
 * the row id (the packaged `DataTable`'s `rowAccessibleName` rule).
 */
function rowLabel<Row>(columns: IdentityTableColumn<Row>[], row: Row, id: string): string {
  const primary = columns.find((column) => column.priority === 'primary');
  const value = primary?.value?.(row);
  return value === null || value === undefined || value === '' ? id : String(value);
}

interface ConfirmCopy {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
}

function confirmCopy<Row>(action: IdentityTableRowAction<Row>, row: Row): ConfirmCopy {
  const options = typeof action.confirm === 'object' ? action.confirm : {};
  const description = typeof options.description === 'function' ? options.description(row) : options.description;
  return {
    title: options.title ?? `${action.label}?`,
    description:
      description ??
      (action.destructive ? 'This action cannot be undone.' : `Are you sure you want to ${action.label.toLowerCase()}?`),
    confirmLabel: options.confirmLabel ?? action.label,
    cancelLabel: options.cancelLabel ?? 'Cancel',
  };
}

interface PendingConfirm<Row> {
  action: IdentityTableRowAction<Row>;
  row: Row;
}

function FallbackTable<Row>(props: IdentityDataTableProps<Row>): ReactElement {
  const { columns, rows, rowId, loading, emptyState, pagination, quickSearch, rowActions = [] } = props;
  const [search, setSearch] = useState(quickSearch?.value ?? '');
  const [pending, setPending] = useState<PendingConfirm<Row> | null>(null);
  const confirmTitleId = useId();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('sm'));
  const hasActions = rowActions.length > 0;
  const isEmpty = rows.length === 0 && !loading;

  const run = (action: IdentityTableRowAction<Row>, row: Row) => {
    if (action.confirm) setPending({ action, row });
    else action.onClick(row);
  };

  const pendingCopy = pending ? confirmCopy(pending.action, pending.row) : null;

  return (
    <Box data-testid={props['data-testid']} data-layout={compact ? 'cards' : 'table'} sx={{ minWidth: 0 }}>
      {quickSearch && (
        <TextField
          size="small"
          value={search}
          placeholder={quickSearch.placeholder}
          slotProps={{ htmlInput: { 'aria-label': quickSearch.ariaLabel ?? quickSearch.placeholder } }}
          onChange={(event) => {
            setSearch(event.target.value);
            quickSearch.onChange(event.target.value);
          }}
          sx={{ mb: 2, width: compact ? '100%' : undefined }}
        />
      )}

      {compact ? (
        <Box aria-busy={loading || undefined}>
          {isEmpty ? (
            <Box sx={{ py: 2 }}>{emptyState}</Box>
          ) : (
            <Stack component="ul" aria-label={props.ariaLabel} spacing={1.5} sx={{ listStyle: 'none', p: 0, m: 0 }}>
              {rows.map((row) => {
                const id = rowId(row);
                const label = rowLabel(columns, row, id);
                const [titleColumn, ...detailColumns] = columns;
                return (
                  <Paper
                    key={id}
                    component="li"
                    variant="outlined"
                    aria-label={label}
                    data-testid="identity-table-card"
                    data-row-id={id}
                    sx={{ p: 1.5, minWidth: 0, overflow: 'hidden' }}
                  >
                    {titleColumn && (
                      <Box sx={{ fontWeight: 600, overflowWrap: 'anywhere', mb: detailColumns.length > 0 ? 1 : 0 }}>
                        {cellContent(titleColumn, row)}
                      </Box>
                    )}
                    {detailColumns.length > 0 && (
                      <Stack component="dl" spacing={0.75} sx={{ m: 0 }}>
                        {detailColumns.map((column) => (
                          <Box key={column.id} sx={{ minWidth: 0 }}>
                            <Typography component="dt" variant="caption" color="text.secondary">
                              {column.label}
                            </Typography>
                            <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
                              {cellContent(column, row)}
                            </Typography>
                          </Box>
                        ))}
                      </Stack>
                    )}
                    {hasActions && (
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
                        {rowActions.map((action) => (
                          <Button
                            key={action.id}
                            size="small"
                            variant="outlined"
                            color={action.destructive ? 'error' : 'primary'}
                            startIcon={action.icon}
                            aria-label={`${action.label} for ${label}`}
                            disabled={action.disabled?.(row) ?? false}
                            onClick={() => run(action, row)}
                          >
                            {action.label}
                          </Button>
                        ))}
                      </Box>
                    )}
                  </Paper>
                );
              })}
            </Stack>
          )}
        </Box>
      ) : (
        <Box sx={{ overflowX: 'auto', maxWidth: '100%' }}>
          <Table size="small" aria-label={props.ariaLabel} aria-busy={loading || undefined}>
            <TableHead>
              <TableRow>
                {columns.map((column) => (
                  <TableCell key={column.id}>{column.label}</TableCell>
                ))}
                {hasActions && <TableCell aria-label="Actions" />}
              </TableRow>
            </TableHead>
            <TableBody>
              {isEmpty ? (
                <TableRow>
                  <TableCell colSpan={columns.length + (hasActions ? 1 : 0)}>{emptyState}</TableCell>
                </TableRow>
              ) : (
                rows.map((row) => {
                  const id = rowId(row);
                  const label = rowLabel(columns, row, id);
                  return (
                    <TableRow key={id}>
                      {columns.map((column) => (
                        <TableCell key={column.id}>{column.render ? column.render(row) : column.value?.(row)}</TableCell>
                      ))}
                      {hasActions && (
                        <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                          {rowActions.map((action) => {
                            const disabled = action.disabled?.(row) ?? false;
                            return (
                              <Tooltip
                                key={action.id}
                                title={(disabled ? action.disabledReason?.(row) : undefined) ?? action.label}
                              >
                                <span>
                                  <IconButton
                                    size="small"
                                    aria-label={`${action.label} for ${label}`}
                                    color={action.destructive && !disabled ? 'error' : 'default'}
                                    disabled={disabled}
                                    onClick={() => run(action, row)}
                                  >
                                    {action.icon ?? action.label}
                                  </IconButton>
                                </span>
                              </Tooltip>
                            );
                          })}
                        </TableCell>
                      )}
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </Box>
      )}

      {pagination && (
        <TablePagination
          component="div"
          count={pagination.total}
          page={pagination.page}
          rowsPerPage={pagination.pageSize}
          rowsPerPageOptions={pagination.pageSizeOptions ?? [pagination.pageSize]}
          onPageChange={(_, page) => pagination.onPaginationChange({ page, pageSize: pagination.pageSize })}
          onRowsPerPageChange={(event) =>
            pagination.onPaginationChange({ page: 0, pageSize: Number(event.target.value) })
          }
        />
      )}

      <Dialog open={pending !== null} onClose={() => setPending(null)} aria-labelledby={confirmTitleId}>
        {pendingCopy && (
          <>
            <DialogTitle id={confirmTitleId}>{pendingCopy.title}</DialogTitle>
            <DialogContent>
              <DialogContentText>{pendingCopy.description}</DialogContentText>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setPending(null)}>{pendingCopy.cancelLabel}</Button>
              <Button
                variant="contained"
                color={pending?.action.destructive ? 'error' : 'primary'}
                onClick={() => {
                  const current = pending;
                  setPending(null);
                  if (current) current.action.onClick(current.row);
                }}
              >
                {pendingCopy.confirmLabel}
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </Box>
  );
}
