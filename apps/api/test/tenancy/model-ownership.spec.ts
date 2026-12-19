// =============================================================================
// Tripwire: every Prisma model is classified, and the classification agrees
// with the schema (issue #725 PP-6.5). Mocked tier: the schema is read from the
// .prisma files; the database-side proof is rls-coverage.db.spec.ts.
// =============================================================================

import { join } from 'node:path';

import { modelOwnershipRegistry, modelsOfKind, orgColumnOf } from '@marinoscar/platform-api/core';
import { PLATFORM_MODEL_OWNERSHIP } from '@marinoscar/platform-api/manifest';
import { readSchemaDatamodel } from '@marinoscar/platform-api/testing';

// Fills the registry: the platform classification, then the app's own.
import '../../src/prisma/ownership';

const SCHEMA = join(__dirname, '..', '..', 'prisma', 'schema');
const datamodel = readSchemaDatamodel(SCHEMA);
const modelNames = datamodel.map((m) => m.name);

describe('model ownership vs prisma/schema/', () => {
  // The literal registration order before the classification was packaged
  // (#866): the packaged inventory, then the (empty) app list.
  it('registers the packaged platform classification in the baseline order', () => {
    expect(modelOwnershipRegistry.ids()).toEqual([
    'StorageObject',
    'StorageObjectChunk',
    'AiRun',
    'AiUsageEvent',
    'AuditEvent',
    'Job',
    'UserSettings',
    'Notification',
    'NotificationDelivery',
    'PushSubscription',
    'UserAiKey',
    'UserIdentity',
    'RefreshToken',
    'PersonalAccessToken',
    'DeviceCode',
    'User',
    'SystemSettings',
    'AiModel',
    'Role',
    'Permission',
    'RolePermission',
    'UserRole',
    'AllowedEmail',
    'DatabaseBackupRun',
    'SoftwareUpdateRun',
    'WorkerNode',
    'NodeCredential',
    'WorkerNodeEvent',
    'AlertRule',
    'AlertIncident',
    'JobStatsRollup',
    'JobNodeSecret',
    'NotificationBroadcast',
    'Organization',
    'Membership',
    'Invite',
    'Group',
    'GroupMember',
    'GroupInvite',
    'Grant',
    'OrgSettings',
    'Credential',
    'UserCredential',
    'OrgCredential',
    'AndroidAppRelease',
    'WebhookEndpoint',
    'WebhookDelivery',
    'StorageMigrationRun',
    'StorageMigrationItem',
    'OAuthClient',
    'OAuthAuthorizationRequest',
    'OAuthGrant',
    'OAuthAuthorizationCode',
    'OAuthToken',
    ]);
    expect(modelOwnershipRegistry.list()).toEqual([...PLATFORM_MODEL_OWNERSHIP]);
  });

  it('classifies every model, and only models that exist', () => {
    const registered = modelOwnershipRegistry.list().map((d) => d.model);
    expect(registered.filter((m) => !modelNames.includes(m))).toEqual([]);
    expect(modelNames.filter((m) => !registered.includes(m))).toEqual([]);
  });

  it('lists exactly the fourteen org models, the org-optional AuditEvent and Job, and the user and system rest', () => {
    expect(modelsOfKind('org').map((d) => d.model).sort()).toEqual([
      'AiRun',
      'AiUsageEvent',
      'Grant',
      'Group',
      'GroupInvite',
      'GroupMember',
      'OrgCredential',
      'OrgSettings',
      'StorageMigrationItem',
      'StorageMigrationRun',
      'StorageObject',
      'StorageObjectChunk',
      'WebhookDelivery',
      'WebhookEndpoint',
    ]);
    expect(modelsOfKind('org-optional').map((d) => d.model)).toEqual(['AuditEvent', 'Job']);
    expect(modelsOfKind('user').map((d) => d.model).sort()).toEqual([
      'DeviceCode',
      'Notification',
      'NotificationDelivery',
      'OAuthAuthorizationCode',
      'OAuthAuthorizationRequest',
      'OAuthGrant',
      'OAuthToken',
      'PersonalAccessToken',
      'PushSubscription',
      'RefreshToken',
      'UserAiKey',
      'UserCredential',
      'UserIdentity',
      'UserSettings',
    ]);
    expect(modelsOfKind('system').map((d) => d.model)).toEqual(
      expect.arrayContaining(['Organization', 'Membership', 'Invite', 'SystemSettings', 'DatabaseBackupRun', 'User']),
    );
  });

  it('gives each org and org-optional model its organization field, and no other model has one', () => {
    for (const model of datamodel) {
      const column = orgColumnOf(model.name);
      const field = model.fields.find((f) => f.name === (column ?? 'orgId') && f.type === 'String');

      if (column === undefined) {
        expect({ model: model.name, hasOrgId: field !== undefined }).toEqual({ model: model.name, hasOrgId: false });
      } else {
        expect({ model: model.name, hasField: field !== undefined }).toEqual({ model: model.name, hasField: true });
      }
    }
  });

  it('declares the org field required on the three NOT NULL tables and optional on usage events, webhooks, audit and jobs', () => {
    const optional = (name: string): boolean => datamodel.find((m) => m.name === name)!.fields.find((f) => f.name === 'orgId')!.isOptional;

    expect(['StorageObject', 'StorageObjectChunk', 'AiRun'].map(optional)).toEqual([false, false, false]);
    expect(['AiUsageEvent', 'WebhookEndpoint', 'WebhookDelivery', 'AuditEvent', 'Job'].map(optional)).toEqual([true, true, true, true, true]);
  });

  it('keeps the org-owned models together: a reference between two of them is a composite key', () => {
    const chunk = datamodel.find((m) => m.name === 'StorageObjectChunk')!;
    const object = chunk.fields.find((f) => f.name === 'object')!;
    expect(object.relation?.fields).toEqual(['objectId', 'orgId']);
    expect(object.relation?.references).toEqual(['id', 'orgId']);
  });
});
