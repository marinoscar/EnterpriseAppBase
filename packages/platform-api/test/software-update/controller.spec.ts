import 'reflect-metadata';

import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ZodValidationPipe } from 'nestjs-zod';
import request from 'supertest';

import { ALLOW_DURING_MAINTENANCE_KEY, HttpExceptionFilter } from '../../src/core/index';
import { JwtAuthGuard, PermissionsGuard, RolesGuard } from '../../src/identity/index';
import { SoftwareUpdateController } from '../../src/software-update/software-update.controller';
import { registerSoftwareUpdateErrorCodes } from '../../src/software-update/software-update.errors';
import { SoftwareUpdateService } from '../../src/software-update/software-update.service';
import { harness, USER_ID, writeCheck, writeDeployed } from './support';

registerSoftwareUpdateErrorCodes();

const RUN = '55555555-5555-4555-8555-555555555555';

async function boot(h = harness()) {
  const allow = {
    canActivate: (ctx: { switchToHttp(): { getRequest(): Record<string, unknown> } }) => {
      const req = ctx.switchToHttp().getRequest();
      req.requestUser = { id: USER_ID };
      req.authCredential = { kind: (req.headers as Record<string, string>)['x-credential'] === 'pat' ? 'pat' : 'jwt', tokenId: 't' };
      return true;
    },
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [SoftwareUpdateController],
    providers: [
      { provide: SoftwareUpdateService, useValue: h.service },
      { provide: APP_PIPE, useClass: ZodValidationPipe },
      { provide: APP_FILTER, useClass: HttpExceptionFilter },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(allow)
    .overrideGuard(RolesGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(PermissionsGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.setGlobalPrefix('api');
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return { app, h };
}

describe('SoftwareUpdateController over HTTP', () => {
  it('400s a wrong confirmation, a bad ref and a version together with no-bump, and starts nothing', async () => {
    const { app, h } = await boot();
    for (const body of [
      { confirmation: 'yes' },
      {},
      { confirmation: 'UPDATE', ref: '-x' },
      { confirmation: 'UPDATE', ref: 'a..b' },
      { confirmation: 'UPDATE', appVersion: 'latest' },
      { confirmation: 'UPDATE', appVersion: '1.0.0', noVersionBump: true },
    ]) {
      const res = await request(app.getHttpServer()).post('/api/admin/software-update/runs').send(body);
      expect(res.status).toBe(400);
    }
    expect(h.prisma.rows).toHaveLength(0);
    await app.close();
  });

  it('400s a version that is not newer with its code and details', async () => {
    const h = harness();
    writeDeployed(h.dir, '1.4.0');
    writeCheck(h.dir, { versionFloor: '1.5.0' });
    const { app } = await boot(h);
    const res = await request(app.getHttpServer())
      .post('/api/admin/software-update/runs')
      .send({ confirmation: 'UPDATE', backupFirst: false, appVersion: '1.5.0' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'SOFTWARE_UPDATE_VERSION_NOT_NEWER', details: { floor: '1.5.0', suggestedVersion: '1.5.1' } });
    expect(h.prisma.rows).toHaveLength(0);
    await app.close();
  });

  it('takes an optional ref on a check and refuses a bad one or an unknown key', async () => {
    const { app } = await boot();
    const check = () => request(app.getHttpServer()).post('/api/admin/software-update/check');
    for (const body of [{}, { ref: 'release' }]) expect((await check().send(body)).status).toBe(202);
    for (const body of [{ ref: '-x' }, { branch: 'main' }]) expect((await check().send(body)).status).toBe(400);
    await app.close();
  });

  it('202s a start with { run, links } and records the credential kind', async () => {
    const { app, h } = await boot();
    const res = await request(app.getHttpServer())
      .post('/api/admin/software-update/runs')
      .set('x-credential', 'pat')
      .send({ confirmation: 'UPDATE', backupFirst: false, ref: 'main' });
    expect(res.status).toBe(202);
    const data = res.body.data ?? res.body;
    expect(data.run).toMatchObject({ status: 'queued', credentialKind: 'pat', ref: 'main' });
    expect(data.links).toEqual({
      self: `/api/admin/software-update/runs/${data.run.id}`,
      events: `/api/admin/software-update/runs/${data.run.id}/events`,
    });
    expect(h.prisma.rows).toHaveLength(1);
    await app.close();
  });

  it('409s with SOFTWARE_UPDATE_ACTIVE, RUNNER_NOT_INSTALLED and NOT_CONFIGURED in the error body', async () => {
    const start = (app: NestFastifyApplication) =>
      request(app.getHttpServer()).post('/api/admin/software-update/runs').send({ confirmation: 'UPDATE', backupFirst: false });

    const a = await boot();
    expect((await start(a.app)).status).toBe(202);
    const active = await start(a.app);
    expect(active.status).toBe(409);
    expect(active.body.code).toBe('SOFTWARE_UPDATE_ACTIVE');
    await a.app.close();

    const b = await boot(harness({ installed: false }));
    const notInstalled = await start(b.app);
    expect(notInstalled.status).toBe(409);
    expect(notInstalled.body.code).toBe('RUNNER_NOT_INSTALLED');
    await b.app.close();

    const c = await boot(harness({ spoolDir: null }));
    const notConfigured = await start(c.app);
    expect(notConfigured.status).toBe(409);
    expect(notConfigured.body.code).toBe('NOT_CONFIGURED');
    await c.app.close();
  });

  it('serves the literal routes before the parameterised ones', async () => {
    const { app } = await boot();
    for (const path of ['/api/admin/software-update', '/api/admin/software-update/form', '/api/admin/software-update/runs']) {
      expect((await request(app.getHttpServer()).get(path)).status).toBe(200);
    }
    expect((await request(app.getHttpServer()).get('/api/admin/software-update/runs/not-a-uuid')).status).toBe(400);
    expect((await request(app.getHttpServer()).get(`/api/admin/software-update/runs/${RUN}`)).status).toBe(404);
    await app.close();
  });

  it('validates the events query', async () => {
    const { app } = await boot();
    const base = `/api/admin/software-update/runs/${RUN}/events`;
    expect((await request(app.getHttpServer()).get(`${base}?limit=501`)).status).toBe(400);
    expect((await request(app.getHttpServer()).get(`${base}?after=-1`)).status).toBe(400);
    expect((await request(app.getHttpServer()).get(`${base}?after=0&limit=5`)).status).toBe(404); // valid query, unknown run
    await app.close();
  });

  it('202s a check and 200s a cancel of an unknown run as 404', async () => {
    const { app } = await boot();
    const check = await request(app.getHttpServer()).post('/api/admin/software-update/check');
    expect(check.status).toBe(202);
    expect((check.body.data ?? check.body).runId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await request(app.getHttpServer()).post(`/api/admin/software-update/runs/${RUN}/cancel`)).status).toBe(404);
    await app.close();
  });
});

describe('route access metadata', () => {
  const proto = SoftwareUpdateController.prototype as unknown as Record<string, () => unknown>;
  const allowed = (name: string): boolean => Reflect.getMetadata(ALLOW_DURING_MAINTENANCE_KEY, proto[name]!) === true;

  it('lets every GET and the cancel through maintenance mode, and nothing that starts work', () => {
    for (const name of ['getStatus', 'getForm', 'listRuns', 'getRun', 'getEvents', 'cancelRun']) expect(allowed(name)).toBe(true);
    for (const name of ['startRun', 'startCheck']) expect(allowed(name)).toBe(false);
  });
});
