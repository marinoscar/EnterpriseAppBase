// Personal access tokens: Revoke and Delete as row actions, and the identity
// fallback table's responsive layout (issue #1225). These run without an app
// table, so they exercise `ui/table.tsx`'s fallback, which is what an app that
// hands no `DataTable` adapter renders.

import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlatformHostProvider } from '../../src/core/index.js';
import { AuthContext, IdentityWebAdaptersProvider } from '../../src/identity/headless/index.js';
import type { PersonalAccessToken } from '../../src/identity/headless/index.js';
import { IdentityTable } from '../../src/identity/ui/table.js';
import { PersonalAccessTokens, UserTokensPage } from '../../src/identity/ui/index.js';
import { createTestPlatformHost } from '../../src/testing/index.js';
import { resetViewportWidth, setViewportWidth } from '../viewport.js';
import { USER, authValue } from './harness.js';

const DAY = 24 * 60 * 60 * 1000;

function token(id: string, name: string, overrides: Partial<PersonalAccessToken> = {}): PersonalAccessToken {
  return {
    id,
    name,
    tokenPrefix: 'pat_ab12',
    durationValue: 30,
    durationUnit: 'days',
    expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
    lastUsedAt: null,
    createdAt: new Date(Date.now() - DAY).toISOString(),
    revokedAt: null,
    ...overrides,
  };
}

const ACTIVE = token('aaaaaaaa-0001', 'ci-token');
const REVOKED = token('bbbbbbbb-0002', 'old-token', { revokedAt: new Date(Date.now() - DAY).toISOString() });
const EXPIRED = token('cccccccc-0003', 'stale-token', { expiresAt: new Date(Date.now() - DAY).toISOString() });

function mount(ui: ReactNode, tokens: PersonalAccessToken[] = [ACTIVE, REVOKED, EXPIRED]) {
  const host = createTestPlatformHost({
    responses: {
      'GET /pat': tokens,
      [`DELETE /pat/${REVOKED.id}/permanent`]: undefined,
      [`DELETE /pat/${ACTIVE.id}`]: undefined,
    },
  });
  render(
    <MemoryRouter>
      <AuthContext.Provider value={authValue({ user: USER })}>
        <PlatformHostProvider host={host}>
          <IdentityWebAdaptersProvider adapters={{}}>{ui}</IdentityWebAdaptersProvider>
        </PlatformHostProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  return host;
}

afterEach(() => act(() => resetViewportWidth()));

describe('PersonalAccessTokens row actions', () => {
  it('enables Revoke only for an active token and Delete only for a revoked or expired one', async () => {
    mount(<PersonalAccessTokens />);
    await screen.findByText('ci-token');

    expect(screen.getByRole('button', { name: /^Revoke for ci-token/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^Delete for ci-token/ })).toBeDisabled();

    expect(screen.getByRole('button', { name: /^Revoke for old-token/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Delete for old-token/ })).toBeEnabled();

    expect(screen.getByRole('button', { name: /^Revoke for stale-token/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Delete for stale-token/ })).toBeEnabled();
  });

  it('asks before deleting, then calls DELETE /pat/:id/permanent and re-reads the list', async () => {
    const user = userEvent.setup();
    const host = mount(<PersonalAccessTokens />);
    await screen.findByText('old-token');

    await user.click(screen.getByRole('button', { name: /^Delete for old-token/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete token?' });
    expect(within(dialog).getByText(/removed from your list permanently\. This cannot be undone\./)).toBeInTheDocument();
    expect(host.requests.some((r) => r.method === 'DELETE')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(host.requests.map((r) => `${r.method} ${r.path}`)).toContain(`DELETE /pat/${REVOKED.id}/permanent`),
    );
    await waitFor(() => expect(host.requests.filter((r) => r.path === '/pat')).toHaveLength(2));
  });

  it('cancelling the Delete dialog sends nothing', async () => {
    const user = userEvent.setup();
    const host = mount(<PersonalAccessTokens />);
    await screen.findByText('old-token');

    await user.click(screen.getByRole('button', { name: /^Delete for old-token/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete token?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(host.requests.some((r) => r.method === 'DELETE')).toBe(false);
  });

  it('asks before revoking with the existing copy', async () => {
    const user = userEvent.setup();
    const host = mount(<PersonalAccessTokens />);
    await screen.findByText('ci-token');

    await user.click(screen.getByRole('button', { name: /^Revoke for ci-token/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke token?' });
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() =>
      expect(host.requests.map((r) => `${r.method} ${r.path}`)).toContain(`DELETE /pat/${ACTIVE.id}`),
    );
  });

  it('on a phone renders one card per token with labelled, wrapping action buttons', async () => {
    act(() => setViewportWidth(360));
    mount(<UserTokensPage />);
    await screen.findByText('ci-token');

    const root = screen.getByTestId('settings-pats-table');
    expect(root).toHaveAttribute('data-layout', 'cards');
    expect(within(root).queryByRole('table')).not.toBeInTheDocument();
    const list = within(root).getByRole('list', { name: 'Personal access tokens' });
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(3);

    const first = cards[0]!;
    // The visible label is the action's text, not only an icon.
    expect(within(first).getByRole('button', { name: /^Revoke for ci-token/ })).toHaveTextContent('Revoke');
    expect(within(first).getByRole('button', { name: /^Delete for ci-token/ })).toHaveTextContent('Delete');
    // The other columns are label/value lines.
    expect(within(first).getByText('Token Prefix')).toBeInTheDocument();
    expect(within(first).getByText('Last Used')).toBeInTheDocument();
    expect(screen.getByText(/create, revoke and delete personal access tokens/i)).toBeInTheDocument();
  });

  it('at tablet and desktop widths keeps the table', async () => {
    act(() => setViewportWidth(1024));
    mount(<UserTokensPage />);
    await screen.findByText('ci-token');

    const root = screen.getByTestId('settings-pats-table');
    expect(root).toHaveAttribute('data-layout', 'table');
    expect(within(root).getByRole('table', { name: 'Personal access tokens' })).toBeInTheDocument();
  });
});

describe('the identity fallback table', () => {
  interface Row {
    id: string;
    name: string;
    note: string;
  }
  const rows: Row[] = [
    { id: 'r1', name: 'Alpha', note: 'first' },
    { id: 'r2', name: 'Beta', note: 'second' },
  ];

  function Fallback(props: { loading?: boolean; rows?: Row[]; onEdit?: (row: Row) => void }) {
    return (
      <IdentityWebAdaptersProvider adapters={{}}>
        <IdentityTable<Row>
          data-testid="fallback"
          ariaLabel="Things"
          columns={[
            { id: 'name', label: 'Name', priority: 'primary', value: (row) => row.name },
            { id: 'note', label: 'Note', priority: 'secondary', value: (row) => row.note },
          ]}
          rows={props.rows ?? rows}
          rowId={(row) => row.id}
          loading={props.loading}
          emptyState={<p>Nothing here</p>}
          quickSearch={{ value: '', onChange: () => undefined, placeholder: 'Search things' }}
          pagination={{ page: 0, pageSize: 10, total: 2, onPaginationChange: () => undefined }}
          rowActions={[{ id: 'edit', label: 'Edit', onClick: props.onEdit ?? (() => undefined) }]}
        />
      </IdentityWebAdaptersProvider>
    );
  }

  it('renders cards below sm, keeping search, paging and the actions', async () => {
    const onEdit = vi.fn();
    const user = userEvent.setup();
    act(() => setViewportWidth(599));
    render(<Fallback onEdit={onEdit} />);

    const root = screen.getByTestId('fallback');
    expect(root).toHaveAttribute('data-layout', 'cards');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('textbox', { name: 'Search things' })).toBeInTheDocument();
    expect(screen.getByText('1–2 of 2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit for Beta' }));
    expect(onEdit).toHaveBeenCalledWith(rows[1]);
  });

  it('renders a table at sm (600px) and up', () => {
    act(() => setViewportWidth(600));
    render(<Fallback />);
    expect(screen.getByTestId('fallback')).toHaveAttribute('data-layout', 'table');
    expect(screen.getByRole('table', { name: 'Things' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit for Alpha' })).toBeInTheDocument();
  });

  it('shows the empty state and marks loading in the card layout', () => {
    act(() => setViewportWidth(360));
    const { rerender } = render(<Fallback rows={[]} />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
    rerender(<Fallback rows={[]} loading />);
    expect(screen.queryByText('Nothing here')).not.toBeInTheDocument();
    expect(screen.getByTestId('fallback').querySelector('[aria-busy="true"]')).not.toBeNull();
  });
});
