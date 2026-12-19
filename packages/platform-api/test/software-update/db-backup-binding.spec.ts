import { DbBackupSoftwareUpdateBackup } from '../../src/db-backup/index';

function make(over: { assert?: () => Promise<void>; run?: { id: string; status: string } | null } = {}) {
  const runner = {
    assertStorageProviderUsable: jest.fn(over.assert ?? (async () => undefined)),
    queueBackup: jest.fn(async () => ({ run: { id: 'run-1' }, job: { id: 'job-1' } })),
  };
  const settings = { getDatabaseBackupPolicy: jest.fn(async () => ({ storageProvider: 's3' })) };
  const prisma = { databaseBackupRun: { findUnique: jest.fn(async () => (over.run === undefined ? { id: 'run-1', status: 'running' } : over.run)) } };
  return { binding: new DbBackupSoftwareUpdateBackup(runner as never, settings as never, prisma as never), runner };
}

describe('DbBackupSoftwareUpdateBackup', () => {
  it('is available when the configured storage provider is usable', async () => {
    expect(await make().binding.availability()).toEqual({ available: true });
  });

  it('is unavailable, with the reason, when the provider check refuses', async () => {
    const { binding } = make({ assert: async () => { throw new Error('storage is not configured'); } });
    expect(await binding.availability()).toEqual({ available: false, reason: 'storage is not configured' });
  });

  it('starts a manual backup for the user through the runner', async () => {
    const { binding, runner } = make();
    expect(await binding.start({ userId: 'u-1' })).toEqual({ backupRunId: 'run-1' });
    expect(runner.queueBackup).toHaveBeenCalledWith({ trigger: 'manual', createdById: 'u-1' });
  });

  it.each([
    ['pending', 'running'],
    ['running', 'running'],
    ['completed', 'succeeded'],
    ['failed', 'failed'],
    ['stale', 'failed'],
  ])('maps a %s backup to %s', async (status, expected) => {
    expect(await make({ run: { id: 'run-1', status } }).binding.status('run-1')).toBe(expected);
  });

  it('treats a vanished backup as failed', async () => {
    expect(await make({ run: null }).binding.status('gone')).toBe('failed');
  });
});
