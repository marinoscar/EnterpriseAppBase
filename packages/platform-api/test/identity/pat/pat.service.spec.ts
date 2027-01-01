import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PatService, computePatExpiry } from '../../../src/identity/pat/pat.service';
import { PrismaService } from '../support/app-doubles';
import { createMockPrismaService, MockPrismaService } from '../support/prisma.mock';
import { CreatePatDto } from '../../../src/identity/pat/dto/create-pat.dto';
import { createHash } from 'node:crypto';
import * as tenancyMode from '../../../src/identity/auth/tenancy-mode';
import { PrincipalCache } from '../../../src/identity/auth/principal-cache/principal-cache.service';

describe('PatService', () => {
  let service: PatService;
  let mockPrisma: MockPrismaService;
  const principalCache = { invalidateUser: jest.fn(), invalidate: jest.fn() };

  const mockUserId = 'user-123';

  const mockPatRecord = {
    id: 'pat-id-123',
    userId: mockUserId,
    name: 'My Token',
    tokenHash: 'stored-hash',
    tokenPrefix: 'pat_abcd',
    durationValue: 30,
    durationUnit: 'days',
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days in future
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockUserWithRelations = {
    id: mockUserId,
    email: 'test@example.com',
    isActive: true,
    displayName: null,
    userRoles: [
      {
        userId: mockUserId,
        roleId: 'role-1',
        role: {
          id: 'role-1',
          name: 'viewer',
          rolePermissions: [
            {
              roleId: 'role-1',
              permissionId: 'perm-1',
              permission: { id: 'perm-1', name: 'user_settings:read', description: null },
            },
          ],
        },
      },
    ],
  };

  beforeEach(async () => {
    mockPrisma = createMockPrismaService();
    // #724: a token is bound to an org. Without a caller context the default
    // org (single mode) is used, and the caller must be an active member.
    mockPrisma.organization.findFirst.mockResolvedValue({ id: 'org-default' } as any);
    mockPrisma.membership.findUnique.mockResolvedValue({ status: 'active' } as any);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PatService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PrincipalCache, useValue: principalCache },
      ],
    }).compile();

    service = module.get<PatService>(PatService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ============================================================================
  // createToken
  // ============================================================================

  describe('createToken', () => {
    it('should return raw token starting with pat_', async () => {
      const dto: CreatePatDto = { name: 'My Token', durationValue: 30, durationUnit: 'days' };

      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      const result = await service.createToken(mockUserId, dto);

      expect(result.token).toMatch(/^pat_/);
      expect(result.token).toHaveLength(4 + 64); // "pat_" + 64 hex chars
    });

    it('should store the SHA256 hash of the token (not the raw token)', async () => {
      const dto: CreatePatDto = { name: 'Secure Token', durationValue: 7, durationUnit: 'days' };

      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      await service.createToken(mockUserId, dto);

      expect(mockPrisma.personalAccessToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/), // SHA256 hex
        }),
      });

      const callArg = (mockPrisma.personalAccessToken.create as jest.Mock).mock.calls[0][0];
      const storedHash = callArg.data.tokenHash;

      // Verify it's a valid SHA256 hex string (64 chars, lowercase hex)
      expect(storedHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('should compute the correct SHA256 hash for the raw token', async () => {
      const dto: CreatePatDto = { name: 'Test', durationValue: 1, durationUnit: 'days' };

      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      const result = await service.createToken(mockUserId, dto);

      const callArg = (mockPrisma.personalAccessToken.create as jest.Mock).mock.calls[0][0];
      const storedHash = callArg.data.tokenHash;

      // Verify the stored hash matches the SHA256 of the returned raw token
      const expectedHash = createHash('sha256').update(result.token).digest('hex');
      expect(storedHash).toBe(expectedHash);
    });

    it('should set tokenPrefix to pat_ + first 4 hex chars', async () => {
      const dto: CreatePatDto = { name: 'Token', durationValue: 1, durationUnit: 'days' };

      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      const result = await service.createToken(mockUserId, dto);

      // tokenPrefix should be pat_ + first 4 chars of the hex part
      const hexPart = result.token.slice(4); // Remove "pat_"
      const expectedPrefix = `pat_${hexPart.slice(0, 4)}`;

      const callArg = (mockPrisma.personalAccessToken.create as jest.Mock).mock.calls[0][0];
      expect(callArg.data.tokenPrefix).toBe(expectedPrefix);
    });

    describe('expiresAt calculation', () => {
      it('should calculate expiresAt correctly for "days" unit', async () => {
        const dto: CreatePatDto = { name: 'Token', durationValue: 30, durationUnit: 'days' };

        mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

        const before = new Date();
        await service.createToken(mockUserId, dto);
        const after = new Date();

        const callArg = (mockPrisma.personalAccessToken.create as jest.Mock).mock.calls[0][0];
        const expiresAt: Date = callArg.data.expiresAt;

        // Should be approximately 30 days from now
        const expectedMin = new Date(before);
        expectedMin.setDate(expectedMin.getDate() + 30);
        const expectedMax = new Date(after);
        expectedMax.setDate(expectedMax.getDate() + 30);

        expect(expiresAt.getTime()).toBeGreaterThanOrEqual(expectedMin.getTime());
        expect(expiresAt.getTime()).toBeLessThanOrEqual(expectedMax.getTime());
      });

      it('should calculate expiresAt correctly for "minutes" unit', async () => {
        const dto: CreatePatDto = { name: 'Token', durationValue: 15, durationUnit: 'minutes' };

        mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

        const before = new Date();
        await service.createToken(mockUserId, dto);
        const after = new Date();

        const callArg = (mockPrisma.personalAccessToken.create as jest.Mock).mock.calls[0][0];
        const expiresAt: Date = callArg.data.expiresAt;

        const expectedMin = new Date(before.getTime() + 15 * 60 * 1000);
        const expectedMax = new Date(after.getTime() + 15 * 60 * 1000);

        expect(expiresAt.getTime()).toBeGreaterThanOrEqual(expectedMin.getTime());
        expect(expiresAt.getTime()).toBeLessThanOrEqual(expectedMax.getTime());
      });

      it('should calculate expiresAt correctly for "months" unit', async () => {
        const dto: CreatePatDto = { name: 'Token', durationValue: 3, durationUnit: 'months' };

        mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

        const before = new Date();
        await service.createToken(mockUserId, dto);
        const after = new Date();

        const callArg = (mockPrisma.personalAccessToken.create as jest.Mock).mock.calls[0][0];
        const expiresAt: Date = callArg.data.expiresAt;

        // Should be approximately 3 months from now
        const expectedMin = new Date(before);
        expectedMin.setMonth(expectedMin.getMonth() + 3);
        const expectedMax = new Date(after);
        expectedMax.setMonth(expectedMax.getMonth() + 3);

        // Allow a 1-second window for test execution time
        expect(expiresAt.getTime()).toBeGreaterThanOrEqual(expectedMin.getTime() - 1000);
        expect(expiresAt.getTime()).toBeLessThanOrEqual(expectedMax.getTime() + 1000);
      });
    });

    it('should return the correct shape from createToken', async () => {
      const dto: CreatePatDto = { name: 'Shape Test', durationValue: 30, durationUnit: 'days' };

      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      const result = await service.createToken(mockUserId, dto);

      expect(result).toHaveProperty('token');
      expect(result).toHaveProperty('id', mockPatRecord.id);
      expect(result).toHaveProperty('name', mockPatRecord.name);
      expect(result).toHaveProperty('tokenPrefix', mockPatRecord.tokenPrefix);
      expect(result).toHaveProperty('expiresAt');
      expect(result).toHaveProperty('createdAt');
      expect(typeof result.expiresAt).toBe('string'); // ISO string
      expect(typeof result.createdAt).toBe('string'); // ISO string
    });

    it('should pass correct userId and name to Prisma create', async () => {
      const dto: CreatePatDto = { name: 'Named Token', durationValue: 30, durationUnit: 'days' };

      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      await service.createToken(mockUserId, dto);

      expect(mockPrisma.personalAccessToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: mockUserId,
          name: 'Named Token',
          durationValue: 30,
          durationUnit: 'days',
        }),
      });
    });
  });

  // ============================================================================
  // listTokens
  // ============================================================================

  describe('listTokens', () => {
    it('should call findMany with correct userId filter', async () => {
      const mockTokens = [mockPatRecord, { ...mockPatRecord, id: 'pat-id-456', name: 'Other Token' }];

      mockPrisma.personalAccessToken.findMany.mockResolvedValue(mockTokens as any);

      const result = await service.listTokens(mockUserId);

      expect(mockPrisma.personalAccessToken.findMany).toHaveBeenCalledWith({
        where: { userId: mockUserId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          tokenPrefix: true,
          durationValue: true,
          durationUnit: true,
          expiresAt: true,
          lastUsedAt: true,
          createdAt: true,
          revokedAt: true,
          // #724: every token names the org it is bound to.
          orgId: true,
        },
      });

      expect(result).toHaveLength(2);
    });

    it('should return empty array when user has no tokens', async () => {
      mockPrisma.personalAccessToken.findMany.mockResolvedValue([]);

      const result = await service.listTokens(mockUserId);

      expect(result).toHaveLength(0);
      expect(result).toEqual([]);
    });

    it('should return tokens ordered by createdAt desc', async () => {
      mockPrisma.personalAccessToken.findMany.mockResolvedValue([mockPatRecord] as any);

      await service.listTokens(mockUserId);

      expect(mockPrisma.personalAccessToken.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { createdAt: 'desc' },
        }),
      );
    });
  });

  // ============================================================================
  // revokeToken
  // ============================================================================

  describe('revokeToken', () => {
    it('should set revokedAt on the token', async () => {
      const patId = 'pat-id-123';

      mockPrisma.personalAccessToken.findFirst.mockResolvedValue(mockPatRecord as any);
      mockPrisma.personalAccessToken.update.mockResolvedValue({
        ...mockPatRecord,
        revokedAt: new Date(),
      } as any);

      await service.revokeToken(mockUserId, patId);

      expect(mockPrisma.personalAccessToken.update).toHaveBeenCalledWith({
        where: { id: mockPatRecord.id },
        data: { revokedAt: expect.any(Date) },
      });
    });

    it('should find token by id and userId (ownership check)', async () => {
      const patId = 'pat-id-123';

      mockPrisma.personalAccessToken.findFirst.mockResolvedValue(mockPatRecord as any);
      mockPrisma.personalAccessToken.update.mockResolvedValue({
        ...mockPatRecord,
        revokedAt: new Date(),
      } as any);

      await service.revokeToken(mockUserId, patId);

      expect(mockPrisma.personalAccessToken.findFirst).toHaveBeenCalledWith({
        where: { id: patId, userId: mockUserId },
      });
    });

    it('should throw NotFoundException when token not found', async () => {
      mockPrisma.personalAccessToken.findFirst.mockResolvedValue(null);

      await expect(service.revokeToken(mockUserId, 'nonexistent-id')).rejects.toThrow(
        NotFoundException,
      );

      await expect(service.revokeToken(mockUserId, 'nonexistent-id')).rejects.toThrow(
        'Token not found',
      );
    });

    it('should throw NotFoundException when token is already revoked', async () => {
      const revokedPat = {
        ...mockPatRecord,
        revokedAt: new Date(Date.now() - 3600000), // revoked 1 hour ago
      };

      mockPrisma.personalAccessToken.findFirst.mockResolvedValue(revokedPat as any);

      await expect(service.revokeToken(mockUserId, revokedPat.id)).rejects.toThrow(
        NotFoundException,
      );

      await expect(service.revokeToken(mockUserId, revokedPat.id)).rejects.toThrow(
        'Token already revoked',
      );

      // Should not call update
      expect(mockPrisma.personalAccessToken.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteToken', () => {
    const past = new Date(Date.now() - 3600000);

    beforeEach(() => {
      mockPrisma.$transaction.mockImplementation(async (arg: any) => arg(mockPrisma));
    });

    it('deletes a revoked token and audits it in the same transaction', async () => {
      mockPrisma.personalAccessToken.findFirst.mockResolvedValue({ ...mockPatRecord, revokedAt: past } as any);

      await service.deleteToken(mockUserId, mockPatRecord.id);

      expect(mockPrisma.personalAccessToken.findFirst).toHaveBeenCalledWith({
        where: { id: mockPatRecord.id, userId: mockUserId },
      });
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.personalAccessToken.delete).toHaveBeenCalledWith({ where: { id: mockPatRecord.id } });
      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: mockUserId,
          action: 'pat:deleted',
          targetType: 'personal_access_token',
          targetId: mockPatRecord.id,
          meta: { name: 'My Token', orgId: null, reason: 'revoked' },
        }),
      });
      expect(principalCache.invalidateUser).toHaveBeenCalledWith(mockUserId);
    });

    it('deletes an expired, unrevoked token with reason expired', async () => {
      mockPrisma.personalAccessToken.findFirst.mockResolvedValue({ ...mockPatRecord, expiresAt: past } as any);

      await service.deleteToken(mockUserId, mockPatRecord.id);

      expect(mockPrisma.personalAccessToken.delete).toHaveBeenCalled();
      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ meta: expect.objectContaining({ reason: 'expired' }) }),
      });
    });

    it('refuses an active token with 409 and keeps the row', async () => {
      mockPrisma.personalAccessToken.findFirst.mockResolvedValue(mockPatRecord as any);

      await expect(service.deleteToken(mockUserId, mockPatRecord.id)).rejects.toThrow(ConflictException);
      await expect(service.deleteToken(mockUserId, mockPatRecord.id)).rejects.toThrow('Revoke the token before deleting it');
      expect(mockPrisma.personalAccessToken.delete).not.toHaveBeenCalled();
      expect(mockPrisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown or foreign token', async () => {
      mockPrisma.personalAccessToken.findFirst.mockResolvedValue(null);

      await expect(service.deleteToken(mockUserId, 'nope')).rejects.toThrow(NotFoundException);
      expect(mockPrisma.personalAccessToken.delete).not.toHaveBeenCalled();
    });
  });

  // ============================================================================
  // validateToken
  // ============================================================================

  describe('validateToken', () => {
    it('should return user for a valid active token', async () => {
      const rawToken = 'pat_' + 'a'.repeat(64);

      const patWithUser = {
        ...mockPatRecord,
        expiresAt: new Date(Date.now() + 86400000), // 1 day in future
        revokedAt: null,
        user: mockUserWithRelations,
      };

      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(patWithUser as any);
      mockPrisma.personalAccessToken.update.mockResolvedValue(patWithUser as any);

      const result = await service.validateToken(rawToken);

      expect(result).not.toBeNull();
      expect(result).toMatchObject({ id: mockUserId, email: 'test@example.com' });
    });

    it('resolveToken also returns the token id (for @AuthCredential())', async () => {
      const rawToken = 'pat_' + 'c'.repeat(64);
      const patWithUser = {
        ...mockPatRecord,
        expiresAt: new Date(Date.now() + 86400000),
        revokedAt: null,
        user: mockUserWithRelations,
      };
      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(patWithUser as any);
      mockPrisma.personalAccessToken.update.mockResolvedValue(patWithUser as any);

      const result = await service.resolveToken(rawToken);

      expect(result?.tokenId).toBe(mockPatRecord.id);
      expect(result?.user).toMatchObject({ id: mockUserId });
    });

    it('should compute SHA256 hash of token before lookup', async () => {
      const rawToken = 'pat_' + 'b'.repeat(64);
      const expectedHash = createHash('sha256').update(rawToken).digest('hex');

      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(null);

      await service.validateToken(rawToken);

      expect(mockPrisma.personalAccessToken.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tokenHash: expectedHash },
        }),
      );
    });

    it('should return null when token does not exist', async () => {
      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(null);

      const result = await service.validateToken('pat_nonexistent_token_hash_here');

      expect(result).toBeNull();
    });

    it('should return null when token is expired', async () => {
      const rawToken = 'pat_' + 'c'.repeat(64);

      const expiredPat = {
        ...mockPatRecord,
        expiresAt: new Date(Date.now() - 86400000), // 1 day in past
        revokedAt: null,
        user: mockUserWithRelations,
      };

      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(expiredPat as any);

      const result = await service.validateToken(rawToken);

      expect(result).toBeNull();
    });

    it('should return null when token is revoked', async () => {
      const rawToken = 'pat_' + 'd'.repeat(64);

      const revokedPat = {
        ...mockPatRecord,
        expiresAt: new Date(Date.now() + 86400000), // 1 day in future
        revokedAt: new Date(Date.now() - 3600000), // revoked 1 hour ago
        user: mockUserWithRelations,
      };

      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(revokedPat as any);

      const result = await service.validateToken(rawToken);

      expect(result).toBeNull();
    });

    it('should return null when user is inactive', async () => {
      const rawToken = 'pat_' + 'e'.repeat(64);

      const patWithInactiveUser = {
        ...mockPatRecord,
        expiresAt: new Date(Date.now() + 86400000),
        revokedAt: null,
        user: { ...mockUserWithRelations, isActive: false },
      };

      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(patWithInactiveUser as any);

      const result = await service.validateToken(rawToken);

      expect(result).toBeNull();
    });

    it('should include user relations for RBAC in the findUnique query (system roles and memberships, #723)', async () => {
      const rawToken = 'pat_' + 'f'.repeat(64);

      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(null);

      await service.validateToken(rawToken);

      expect(mockPrisma.personalAccessToken.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          include: {
            user: {
              include: {
                userRoles: {
                  include: {
                    role: {
                      include: {
                        rolePermissions: {
                          include: { permission: true },
                        },
                      },
                    },
                  },
                },
                memberships: {
                  include: {
                    org: { select: { id: true, isDefault: true } },
                    role: {
                      include: {
                        rolePermissions: {
                          include: { permission: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        }),
      );
    });
  });

  // ============================================================================
  // cleanupExpiredTokens
  // ============================================================================

  describe('cleanupExpiredTokens', () => {
    it('should call deleteMany with correct OR conditions', async () => {
      mockPrisma.personalAccessToken.deleteMany.mockResolvedValue({ count: 3 });

      const result = await service.cleanupExpiredTokens();

      expect(mockPrisma.personalAccessToken.deleteMany).toHaveBeenCalledWith({
        where: {
          OR: [
            { expiresAt: { lt: expect.any(Date) } },
            {
              revokedAt: { not: null, lt: expect.any(Date) },
            },
          ],
        },
      });

      expect(result).toBe(3);
    });

    it('should return count of deleted records', async () => {
      mockPrisma.personalAccessToken.deleteMany.mockResolvedValue({ count: 42 });

      const result = await service.cleanupExpiredTokens();

      expect(result).toBe(42);
    });

    it('should return 0 when nothing to clean up', async () => {
      mockPrisma.personalAccessToken.deleteMany.mockResolvedValue({ count: 0 });

      const result = await service.cleanupExpiredTokens();

      expect(result).toBe(0);
    });

    it('should use 30 days ago as the threshold for revoked tokens', async () => {
      mockPrisma.personalAccessToken.deleteMany.mockResolvedValue({ count: 0 });

      const before = new Date();
      await service.cleanupExpiredTokens();
      const after = new Date();

      const callArg = (mockPrisma.personalAccessToken.deleteMany as jest.Mock).mock.calls[0][0];
      const revokedThreshold: Date = callArg.where.OR[1].revokedAt.lt;

      // Threshold should be approximately 30 days ago
      const expectedMin = new Date(before);
      expectedMin.setDate(expectedMin.getDate() - 30);
      const expectedMax = new Date(after);
      expectedMax.setDate(expectedMax.getDate() - 30);

      expect(revokedThreshold.getTime()).toBeGreaterThanOrEqual(expectedMin.getTime());
      expect(revokedThreshold.getTime()).toBeLessThanOrEqual(expectedMax.getTime());
    });
  });
  // ============================================================================
  // Org binding (#724)
  // ============================================================================

  describe('org binding (#724)', () => {
    const dto: CreatePatDto = { name: 'CI', durationValue: 30, durationUnit: 'days' };
    const member = (orgId: string, status = 'active') => ({
      orgId,
      status,
      lastActiveAt: null,
      org: { id: orgId, isDefault: false },
      role: { name: 'viewer', rolePermissions: [] },
    });
    const tokenRow = (orgId: string | null, memberships: unknown[]) => ({
      ...mockPatRecord,
      orgId,
      expiresAt: new Date(Date.now() + 86400000),
      revokedAt: null,
      user: { ...mockUserWithRelations, memberships },
    });

    afterEach(() => jest.restoreAllMocks());

    it('binds a new token to the caller\'s active org, with no second lookup', async () => {
      mockPrisma.personalAccessToken.create.mockResolvedValue({ ...mockPatRecord, orgId: 'org-a' } as any);

      const result = await service.createToken(mockUserId, dto, { activeOrgId: 'org-a' });

      expect(mockPrisma.personalAccessToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ orgId: 'org-a' }),
      });
      expect(mockPrisma.membership.findUnique).not.toHaveBeenCalled();
      expect(result.orgId).toBe('org-a');
    });

    it('binds to an explicit orgId the caller is an active member of', async () => {
      mockPrisma.membership.findUnique.mockResolvedValue({ status: 'active' } as any);
      mockPrisma.personalAccessToken.create.mockResolvedValue(mockPatRecord as any);

      await service.createToken(mockUserId, { ...dto, orgId: 'org-b' }, { activeOrgId: 'org-a' });

      expect(mockPrisma.membership.findUnique).toHaveBeenCalledWith({
        where: { orgId_userId: { orgId: 'org-b', userId: mockUserId } },
        select: { status: true },
      });
      expect(mockPrisma.personalAccessToken.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ orgId: 'org-b' }),
      });
    });

    it('refuses (400) an orgId the caller is not an active member of, writing nothing', async () => {
      for (const membership of [null, { status: 'suspended' }]) {
        mockPrisma.membership.findUnique.mockResolvedValueOnce(membership as any);
        await expect(
          service.createToken(mockUserId, { ...dto, orgId: 'org-x' }, { activeOrgId: 'org-a' }),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(mockPrisma.personalAccessToken.create).not.toHaveBeenCalled();
    });

    it('audits create and revoke with the bound org in meta, and invalidates after a revoke', async () => {
      mockPrisma.personalAccessToken.create.mockResolvedValue({ ...mockPatRecord, orgId: 'org-a' } as any);
      await service.createToken(mockUserId, dto, { activeOrgId: 'org-a' });
      expect(mockPrisma.auditEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'pat:created',
          targetType: 'personal_access_token',
          targetId: mockPatRecord.id,
          meta: { name: 'CI', orgId: 'org-a' },
        }),
      });

      mockPrisma.personalAccessToken.findFirst.mockResolvedValue({ ...mockPatRecord, orgId: 'org-a' } as any);
      mockPrisma.personalAccessToken.update.mockResolvedValue({} as any);
      await service.revokeToken(mockUserId, mockPatRecord.id);
      expect(mockPrisma.auditEvent.create).toHaveBeenLastCalledWith({
        data: expect.objectContaining({ action: 'pat:revoked', meta: { name: mockPatRecord.name, orgId: 'org-a' } }),
      });
      expect(principalCache.invalidateUser).toHaveBeenCalledWith(mockUserId);
      expect(principalCache.invalidateUser.mock.invocationCallOrder[0]).toBeGreaterThan(
        (mockPrisma.personalAccessToken.update as jest.Mock).mock.invocationCallOrder[0],
      );
    });

    it('honours a bound token while the membership is active, binding the org to the user', async () => {
      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(tokenRow('org-a', [member('org-a')]) as any);
      mockPrisma.personalAccessToken.update.mockResolvedValue({} as any);

      const resolved = await service.resolveToken('pat_' + 'd'.repeat(64));

      expect(resolved?.user.activeOrgId).toBe('org-a');
      expect(resolved?.user.tokenKind).toBe('pat');
    });

    it('refuses a bound token once the membership is removed or suspended', async () => {
      for (const memberships of [[], [member('org-a', 'suspended')], [member('org-b')]]) {
        mockPrisma.personalAccessToken.findUnique.mockResolvedValueOnce(tokenRow('org-a', memberships) as any);
        await expect(service.validateToken('pat_' + 'e'.repeat(64))).resolves.toBeNull();
      }
    });

    it('a token from before #724 (no org) is honoured in single mode only', async () => {
      mockPrisma.personalAccessToken.update.mockResolvedValue({} as any);
      mockPrisma.personalAccessToken.findUnique.mockResolvedValue(tokenRow(null, []) as any);
      await expect(service.validateToken('pat_' + 'f'.repeat(64))).resolves.not.toBeNull();

      jest.spyOn(tenancyMode, 'currentTenancyMode').mockReturnValue('multi');
      await expect(service.validateToken('pat_' + 'f'.repeat(64))).resolves.toBeNull();
    });
  });
});

describe('computePatExpiry (calendar arithmetic in the requester zone)', () => {
  // 2026-01-31 20:30 in Costa Rica (UTC-6) is 2026-02-01T02:30Z: UTC month math would start from February.
  const lateJan31 = new Date('2026-02-01T02:30:00.000Z');

  it('clamps a month end in the requester zone: Jan 31 + 1 month is Feb 28, time of day kept', () => {
    const expiry = computePatExpiry(lateJan31, 'months', 1, 'America/Costa_Rica');
    expect(expiry.toISOString()).toBe('2026-03-01T02:30:00.000Z'); // Feb 28 20:30 local
  });

  it('is leap-year aware', () => {
    expect(computePatExpiry(new Date('2028-01-31T12:00:00.000Z'), 'months', 1, 'UTC').toISOString()).toBe('2028-02-29T12:00:00.000Z');
  });

  it('keeps the wall-clock time of day across a DST change when adding days', () => {
    // 10:00 CST on 2026-03-07 plus 2 days is 10:00 CDT on 2026-03-09: 47 hours later, not 48.
    const start = new Date('2026-03-07T16:00:00.000Z');
    expect(computePatExpiry(start, 'days', 2, 'America/Chicago').toISOString()).toBe('2026-03-09T15:00:00.000Z');
    expect(computePatExpiry(start, 'days', 2, 'UTC').toISOString()).toBe('2026-03-09T16:00:00.000Z');
  });

  it('adds minutes as elapsed time and treats a missing or invalid zone as UTC', () => {
    const start = new Date('2026-03-07T16:00:00.000Z');
    expect(computePatExpiry(start, 'minutes', 90, 'America/Chicago').toISOString()).toBe('2026-03-07T17:30:00.000Z');
    expect(computePatExpiry(start, 'days', 1, null).toISOString()).toBe('2026-03-08T16:00:00.000Z');
    expect(computePatExpiry(start, 'days', 1, 'Nope/Zone').toISOString()).toBe('2026-03-08T16:00:00.000Z');
  });
});
