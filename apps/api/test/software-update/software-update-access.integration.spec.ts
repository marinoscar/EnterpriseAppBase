import { createHash, randomUUID } from 'crypto';
import request from 'supertest';
import {
  DatabaseHealthIndicator,
  MAINTENANCE_ERROR_MARKER,
  MaintenanceModeService,
} from '@marinoscar/platform-api/host';
import { DEFAULT_SYSTEM_SETTINGS } from '../../src/common/types/settings.types';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import {
  authHeader,
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  type TestUser,
} from '../helpers/auth-mock.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { TestContext, closeTestApp, createTestApp } from '../helpers/test-app.helper';

// =============================================================================
// /api/admin/software-update: who may call it, and what stays reachable
// =============================================================================
//
// The real request pipeline (real `JwtAuthGuard`, `RolesGuard`,
// `PermissionsGuard`, `MaintenanceGuard`), the mocked database. The controller
// spec in packages/platform-api overrides the guards, so this is the suite that
// proves the routes are actually fenced:
//
//   * a write route (`POST /check`, `POST /runs`, `POST /runs/:id/cancel`) is
//     403 for a non-admin and for an admin whose token lacks
//     `software_update:write`, and the service is never reached (no row);
//   * a read route is 403 without `software_update:read`;
//   * with maintenance mode ON, a `pat_` bearer is blocked everywhere (503),
//     except on the routes marked `@AllowDuringMaintenance()`: the GETs and the
//     cancel. The two start routes stay blocked.
// =============================================================================

const BASE = '/api/admin/software-update';
const RUN_ID = '55555555-5555-4555-8555-555555555555';
const WRITE_ROUTES: Array<['post', string, object]> = [
  ['post', `${BASE}/check`, {}],
  ['post', `${BASE}/runs`, { confirmation: 'UPDATE', backupFirst: false }],
  ['post', `${BASE}/runs/${RUN_ID}/cancel`, {}],
];
const READ_ROUTES = [BASE, `${BASE}/form`, `${BASE}/runs`, `${BASE}/runs/${RUN_ID}`, `${BASE}/runs/${RUN_ID}/events`];

describe('Software update access (integration)', () => {
  let context: TestContext;
  let maintenance: MaintenanceModeService;
  let settingsRow: { id: string; key: string; version: number; updatedAt: Date; updatedByUserId: string | null; value: Record<string, unknown> };

  beforeAll(async () => {
    context = await createTestApp({
      useMockDatabase: true,
      overrideProviders: [
        { provide: DatabaseHealthIndicator, useValue: { isHealthy: (k: string) => Promise.resolve({ [k]: { status: 'up' } }) } },
      ],
    });
    maintenance = context.module.get(MaintenanceModeService);
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    settingsRow = {
      id: '99999999-9999-4999-8999-999999999999',
      key: 'global',
      version: 1,
      updatedAt: new Date(),
      updatedByUserId: null,
      value: structuredClone(DEFAULT_SYSTEM_SETTINGS) as unknown as Record<string, unknown>,
    };
    (context.prismaMock.systemSettings.findUnique as jest.Mock).mockImplementation(async () => settingsRow);
    maintenance.setInMemoryOverride(null);
    maintenance.invalidateCache();
    delete process.env.MAINTENANCE_MODE;
  });

  const openWindow = () => {
    settingsRow.value.maintenance = { ...DEFAULT_SYSTEM_SETTINGS.maintenance, enabled: true, allowAdmins: true };
    maintenance.invalidateCache();
  };

  /** Removes one permission from every role the mock user holds (system and org). */
  async function withoutPermission(user: TestUser, permission: string): Promise<void> {
    const full = await (context.prismaMock.user.findUnique as jest.Mock)({ where: { id: user.id } });
    const strip = (role: { rolePermissions?: Array<{ permission: { name: string } }> }) => {
      role.rolePermissions = (role.rolePermissions ?? []).filter((rp) => rp.permission.name !== permission);
    };
    for (const ur of full.userRoles ?? []) strip(ur.role);
    for (const m of full.memberships ?? []) strip(m.role);
  }

  /** A live PAT owned by `user`, accepted by the real `PatService`. */
  async function patFor(user: TestUser): Promise<string> {
    const raw = `pat_${randomUUID().replace(/-/g, '')}`;
    const hash = createHash('sha256').update(raw).digest('hex');
    const fullUser = await (context.prismaMock.user.findUnique as jest.Mock)({ where: { id: user.id } });
    (context.prismaMock.personalAccessToken.findUnique as jest.Mock).mockImplementation(
      async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === hash
          ? {
              id: randomUUID(),
              userId: user.id,
              name: 'software update access fixture',
              tokenHash: hash,
              tokenPrefix: raw.slice(0, 8),
              expiresAt: new Date(Date.now() + 86_400_000),
              lastUsedAt: null,
              revokedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              user: fullUser,
            }
          : null,
    );
    (context.prismaMock.personalAccessToken.update as jest.Mock).mockResolvedValue({});
    return raw;
  }

  const send = (method: 'get' | 'post', path: string, headers: Record<string, string>, body?: object) => {
    const req = request(context.app.getHttpServer())[method](path).set(headers);
    return body === undefined ? req : req.send(body);
  };

  describe('writes need software_update:write', () => {
    it.each(WRITE_ROUTES)('%s %s is 401 without a credential', async (method, path, body) => {
      await send(method, path, {}, body).expect(401);
    });

    it.each([
      ['a viewer', createMockViewerUser],
      ['a contributor', createMockContributorUser],
    ])('403s %s on every write route and records nothing', async (_label, make) => {
      const user = await make(context);
      for (const [method, path, body] of WRITE_ROUTES) {
        await send(method, path, authHeader(user.accessToken), body).expect(403);
      }
      expect(context.prismaMock.softwareUpdateRun.create).not.toHaveBeenCalled();
    });

    it('403s an admin whose role lacks software_update:write (permission, not role, is enforced)', async () => {
      const admin = await createMockAdminUser(context);
      await withoutPermission(admin, 'software_update:write');
      for (const [method, path, body] of WRITE_ROUTES) {
        await send(method, path, authHeader(admin.accessToken), body).expect(403);
      }
      expect(context.prismaMock.softwareUpdateRun.create).not.toHaveBeenCalled();
    });

    it('403s a PAT held by a non-admin on POST /runs and /check', async () => {
      const viewer = await createMockViewerUser(context);
      const pat = await patFor(viewer);
      await send('post', `${BASE}/check`, authHeader(pat), {}).expect(403);
      await send('post', `${BASE}/runs`, authHeader(pat), { confirmation: 'UPDATE' }).expect(403);
    });

    it('lets an admin past the guards on a write (the body is validated next: 400, not 403)', async () => {
      const admin = await createMockAdminUser(context);
      await send('post', `${BASE}/runs`, authHeader(admin.accessToken), { confirmation: 'yes' }).expect(400);
    });
  });

  describe('reads need software_update:read', () => {
    it.each(READ_ROUTES)('GET %s is 403 for a viewer and for an admin without software_update:read', async (path) => {
      const viewer = await createMockViewerUser(context);
      await send('get', path, authHeader(viewer.accessToken)).expect(403);

      const admin = await createMockAdminUser(context);
      await withoutPermission(admin, 'software_update:read');
      await send('get', path, authHeader(admin.accessToken)).expect(403);
    });

    it('is 401 without a credential', async () => {
      await send('get', `${BASE}/form`, {}).expect(401);
    });
  });

  describe('during a maintenance window', () => {
    it('answers the GET routes for a PAT-authenticated admin', async () => {
      const admin = await createMockAdminUser(context);
      const pat = await patFor(admin);
      (context.prismaMock.softwareUpdateRun.findMany as jest.Mock).mockResolvedValue([]);
      (context.prismaMock.softwareUpdateRun.count as jest.Mock).mockResolvedValue(0);
      (context.prismaMock.softwareUpdateRun.findUnique as jest.Mock).mockResolvedValue(null);
      (context.prismaMock.softwareUpdateRun.findFirst as jest.Mock).mockResolvedValue(null);
      openWindow();

      // Control: the same PAT is blocked on a route that is not exempt.
      const blocked = await send('get', '/api/users', authHeader(pat)).expect(503);
      expect(blocked.body.details.reason).toBe(MAINTENANCE_ERROR_MARKER);

      for (const path of READ_ROUTES) {
        const res = await send('get', path, authHeader(pat));
        // Reached the controller: whatever the route answers, it is not the window's 503.
        const seen = `${path} -> ${res.status} ${JSON.stringify(res.body)}`;
        expect({ seen, blocked: res.body?.details?.reason === MAINTENANCE_ERROR_MARKER }).toEqual({ seen, blocked: false });
        expect({ seen, retryAfter: res.headers['retry-after'] }).toEqual({ seen, retryAfter: undefined });
        expect({ seen, ok: [200, 404].includes(res.status) }).toEqual({ seen, ok: true });
      }
    });

    it('keeps POST /runs and POST /check blocked for the same PAT, but not the cancel', async () => {
      const admin = await createMockAdminUser(context);
      const pat = await patFor(admin);
      openWindow();

      for (const path of [`${BASE}/runs`, `${BASE}/check`]) {
        const res = await send('post', path, authHeader(pat), { confirmation: 'UPDATE' }).expect(503);
        expect(res.body.details.reason).toBe(MAINTENANCE_ERROR_MARKER);
      }
      expect(context.prismaMock.softwareUpdateRun.create).not.toHaveBeenCalled();

      (context.prismaMock.softwareUpdateRun.findUnique as jest.Mock).mockResolvedValue(null);
      const cancel = await send('post', `${BASE}/runs/${RUN_ID}/cancel`, authHeader(pat), {});
      expect(cancel.body?.details?.reason).not.toBe(MAINTENANCE_ERROR_MARKER);
      expect(cancel.status).not.toBe(503);
    });

    it('still 403s a non-admin PAT on a GET route (the exemption skips the window, not authorization)', async () => {
      const viewer = await createMockViewerUser(context);
      const pat = await patFor(viewer);
      openWindow();
      await send('get', BASE, authHeader(pat)).expect(403);
    });
  });
});
