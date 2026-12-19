# Testing

How this repository is tested: which tiers exist, what each one can and
cannot prove, how to run them, and how to add a test. This is the only
testing document; the testing agent (`.claude/agents/testing-dev.md`) points
here.

## Contents

1. [Overview](#overview)
2. [Running tests](#running-tests)
3. [API unit tests](#api-unit-tests)
4. [API integration tests](#api-integration-tests)
5. [API real-Postgres tests](#api-real-postgres-tests)
6. [API real-GreptimeDB tests](#api-real-greptimedb-tests)
7. [Tripwire suites](#tripwire-suites)
8. [API test configuration](#api-test-configuration)
9. [Web tests](#web-tests)
10. [CLI tests](#cli-tests)
11. [End-to-end tests (Playwright)](#end-to-end-tests-playwright)
12. [Visual regression](#visual-regression)
13. [Consumer smoke (packed and published packages)](#consumer-smoke-packed-and-published-packages)
14. [Mocking OAuth](#mocking-oauth)
15. [Writing a new test](#writing-a-new-test)
16. [CI: what runs when](#ci-what-runs-when)
17. [Common issues](#common-issues)

## Overview

| Tier | File pattern | Uses | Command | CI job |
|---|---|---|---|---|
| API unit | `apps/api/src/**/*.spec.ts` | Jest, `@nestjs/testing`, mocked dependencies | `npm test --workspace=api` | `api-test` (2 shards) |
| API integration | `apps/api/test/**/*.integration.spec.ts` (60 files) | Full `AppModule` on Fastify, Supertest, **mocked** Prisma | `npm test --workspace=api` | `api-test` |
| API real-Postgres | `**/*.db.spec.ts` (26 files) | A real, migrated PostgreSQL 16; `pg_dump`/`pg_restore` for backup suites | `npm run test:db --workspace=api` | `api-db` (3 shards) |
| API real-GreptimeDB | `packages/platform-api/src/telemetry/telemetry.greptime.spec.ts` | A real, disposable GreptimeDB standalone | `npm run test:greptime --workspace=@marinoscar/platform-api` | `greptime` |
| Web | `apps/web/src/**/*.test.{ts,tsx}` | Vitest, jsdom, React Testing Library, MSW | `npm run test:run --workspace=web` | `web-test` (6 shards) |
| CLI | `apps/cli/src/**/*.test.{ts,tsx}` | Vitest, Node environment | `npm run test:run --workspace=cli` | `apps` and `docs` |
| End-to-end | `tests/e2e/specs/*.spec.ts` | Playwright against the running Compose stack, `/testing/login` bypass | `cd tests/e2e && npm test` | none (run locally) |
| Visual regression | `tests/visual/specs/*.spec.ts` | Playwright, pinned Chromium, a Vite harness; no API or database | see [Visual regression](#visual-regression) | `visual` |
| Worker cycle e2e | `apps/api/scripts/worker-cycle-e2e.mjs` (+ `worker-e2e/`) | The compiled API on a real PostgreSQL, the packaged node CLI (`node enroll`, `node register`, `node start`) with one test executor, no Docker daemon: enrol, claim, run, settle, result persisted, the job-scoped credential held in node memory only and revoked on settle (#881) | `npm run test:worker-e2e --workspace=api` (after `build`, `prisma:migrate`, `prisma:seed`) | `worker-e2e` |
| Consumer smoke | `tests/consumer-smoke/{api,web}` | The platform packages installed from tarballs, npm or a GitHub release into minimal apps outside the repository; `node:test`, Vitest | `npm run smoke:consumer` | `pack-smoke` (ci.yml), `github-release` and `registry-smoke` (release.yml) |

Only `*.db.spec.ts` needs a database; the integration tier mocks `PrismaService`.

## Running tests

There is no root `npm test`. Run each workspace, or use the root shortcuts
`npm run api:test` and `npm run web:test`.

```bash
# API: unit + integration (no database needed)
npm test --workspace=api
npm run test:watch --workspace=api
npm run test:cov --workspace=api          # coverage in apps/api/coverage
npm run test:debug --workspace=api        # node --inspect-brk, run in band

# API: real-Postgres tier (needs a database, see below)
npm run test:db --workspace=api

npm test --workspace=api -- users.integration          # one file
npm test --workspace=api -- -t "should return 403"     # one test by name
npm test --workspace=api -- --shard=1/2                # one CI shard

# Type-checking (Jest does not type-check)
npm run typecheck --workspace=api   # also web, cli

# Web: once, watch, coverage, Vitest UI
npm run test:run --workspace=web
npm test --workspace=web
npm run test:coverage --workspace=web
npm run test:ui --workspace=web

# CLI
npm run test:run --workspace=cli
```

API script reference (`apps/api/package.json`):

| Script | Runs |
|---|---|
| `test`, `test:unit` | Every `*.spec.ts` except `*.db.spec.ts` (identical scripts) |
| `test:watch`, `test:cov`, `test:ci` | The same set, watching / with coverage / with coverage and JUnit |
| `test:db` | Only `*.db.spec.ts`, `--runInBand` |
| `test:all` | Everything, including `*.db.spec.ts` |

## API unit tests

Unit tests sit next to the code they test (`auth.service.ts` →
`auth.service.spec.ts`). They build a small `TestingModule` with only the
class under test and mocked collaborators. The largest groups are services,
job handlers, cron tasks, DTOs (Zod schemas), mappers, guards and the AI
provider conformance kit.

```typescript
import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { createMockPrismaService, MockPrismaService } from '../../test/mocks/prisma.mock';
import { PatService } from './pat.service';

describe('PatService', () => {
  let service: PatService;
  let prisma: MockPrismaService;

  beforeEach(async () => {
    prisma = createMockPrismaService();
    const module = await Test.createTestingModule({
      providers: [PatService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(PatService);
  });

  it('refuses to revoke a token the caller does not own', async () => {
    prisma.personalAccessToken.findFirst.mockResolvedValue(null);
    await expect(service.revokeToken('user-1', 'pat-1')).rejects.toThrow(NotFoundException);
  });
});
```

Mock every other collaborator with a plain object of `jest.fn()` members
(`{ provide: JobsService, useValue: { enqueue: jest.fn() } }`).

## API integration tests

`*.integration.spec.ts` files under `apps/api/test/` drive real HTTP requests
through the **whole** application: every module, guard, pipe, filter and
interceptor that `AppModule` wires, on the Fastify adapter. Only the database
(and anything a spec opts to replace) is a mock. They prove routing, auth,
RBAC, validation, the response envelope and error mapping end to end.

### Layout

| Path | Contents |
|---|---|
| `test/helpers/` | `test-app.helper.ts` (app bootstrap), `auth-mock.helper.ts` (mock users, real JWTs), `scratch-database.helper.ts` and `tmp-storage-provider.helper.ts` (db tier) |
| `test/mocks/` | `prisma.mock.ts`, `google-oauth.mock.ts`, `storage-provider.mock.ts`, `pg-process.mock.ts` (fake `pg_dump`/`pg_restore`) |
| `test/fixtures/` | `mock-setup.helper.ts` (`setupBaseMocks`, `setupMockUser`, ...), `test-data.factory.ts` (`createMockUser`, `mockRoles`), user/role/settings fixtures |
| `test/<area>/` | Specs by feature: `auth`, `rbac`, `settings`, `ai`, `jobs`, `nodes`, `storage`, `notifications`, ... |

`test/setup.ts` loads `apps/api/.env.test` (JWT secret, a dummy Google client
id, `OTEL_ENABLED=false`, the test database address) and sets
`NODE_ENV=test`.

### `test-app.helper.ts`

```typescript
createTestApp(options?: {
  useMockDatabase?: boolean;                 // default true
  registerRoutes?: (app) => void;            // raw Fastify routes, added before init()
  overrideProviders?: { provide; useValue }[]; // extra substitutions
}): Promise<TestContext>

interface TestContext { app; prisma; prismaMock; module; isMocked }
closeTestApp(context): Promise<void>
```

With the default mocked database it:

- compiles the full `AppModule`, overriding `PrismaService` with the shared
  `prismaMock` and `JobWorker` with an empty object (so no polling loop runs);
- applies each `overrideProviders` entry, for a spec that needs to control one
  slice (a mail transport, a storage provider) while every other provider
  stays real;
- registers `@fastify/cookie` and `@fastify/multipart` the way `main.ts` does,
  sets the `api` prefix, and relies on the global `ZodValidationPipe` from
  `AppModule`;
- calls `app.init()` and waits for Fastify to be ready.

`useMockDatabase: false` compiles `AppModule` with no overrides. No suite in
the repository uses it; real-database coverage lives in the `*.db.spec.ts`
tier instead.

### `auth-mock.helper.ts`

| Function | Returns |
|---|---|
| `createMockTestUser(context, options?)` | Registers a mock user in `prismaMock` (via `setupMockUser`) and signs a real JWT with the app's own `JwtService`. `options` take `email`, `roleName`, `isActive` and so on |
| `createMockAdminUser(context, email?)` | The same, with the `admin` role |
| `createMockContributorUser` / `createMockViewerUser` / `createMockInactiveUser` | The other roles, and an inactive user |
| `authHeader(token)` | `{ Authorization: 'Bearer <token>' }` |

Because the JWT strategy reloads the user from Prisma on every request, the
mock user registered by these helpers is what the guards see.

### Mocked Prisma

`test/mocks/prisma.mock.ts` exports:

- `prismaMock`: a `mockDeep<PrismaClient>()` from `jest-mock-extended`, typed
  `any` so tests can return partial rows;
- `resetPrismaMock()`: call in `beforeEach`;
- `mockPrismaTransaction()`: makes `$transaction` run callbacks and arrays
  against the mock;
- `createMockPrismaService()`: a fresh deep mock for unit tests.

`fixtures/mock-setup.helper.ts` layers sensible defaults on top:
`setupBaseMocks()` (roles, permissions, users, system settings, audit events,
user settings), `setupMockUserList`, `setupMockAllowedEmail(List)`,
`setupMockSystemSettings`, `setupMockUserSettings`.

### A typical integration spec

```typescript
import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks, setupMockUserList } from './fixtures/mock-setup.helper';
import { createMockAdminUser, createMockViewerUser, authHeader } from './helpers/auth-mock.helper';

describe('Users (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
  });

  it('returns 401 without a token', async () => {
    await request(context.app.getHttpServer()).get('/api/users').expect(401);
  });

  it('returns 403 without users:read', async () => {
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer())
      .get('/api/users')
      .set(authHeader(viewer.accessToken))
      .expect(403);
  });

  it('lists users for an admin', async () => {
    const admin = await createMockAdminUser(context);
    setupMockUserList([
      { email: admin.email, roleName: 'admin' },
      { email: 'user1@example.com', roleName: 'viewer' },
    ]);

    const res = await request(context.app.getHttpServer())
      .get('/api/users')
      .set(authHeader(admin.accessToken))
      .expect(200);

    expect(res.body.data.items).toHaveLength(2);
  });
});
```

For a PAT, pass `Authorization: Bearer pat_…` and mock
`prismaMock.personalAccessToken.findUnique`; `test/auth/pat-universality.integration.spec.ts`
proves a PAT works on every authenticated route.

A mock returns whatever the test told it to; it proves nothing about SQL,
indexes, constraints, locks or isolation. For those, write a `*.db.spec.ts`.

## API real-Postgres tests

`*.db.spec.ts` suites observe real PostgreSQL: the job claim's
`FOR UPDATE SKIP LOCKED`, the partial unique indexes Prisma cannot declare,
`ON DELETE SET NULL` foreign keys, two executors racing for one row, a lease
expiring between compute and submit, a real `pg_dump` streamed into storage,
and a database renamed under a live pool during restore.

They are excluded from every Jest script except `test:db` and `test:all`, so
a plain `npm test` never needs a database.

### Where they live

| Location | Covers |
|---|---|
| `apps/api/test/jobs/` | Claim, enqueue dedup, lease renewal, stuck reset, history purge, insights, admin delete veto, terminal-write claim guard, schema indexes |
| `apps/api/test/nodes/` | Node schema and FKs, claim contention with the in-process worker, fleet lifecycle, the `example.checksum` data plane, `job_node_secrets` schema |
| `apps/api/test/integration/` | Cross-seam scenarios: queue/fleet concurrency, node lease boundary, backup round trip, restore round trip |
| `apps/api/test/broadcasts/` | Broadcast model indexes and defaults, chunked fan-out |
| `apps/api/test/ai/ai-usage.db.spec.ts` | Usage aggregation SQL |
| `apps/api/test/credentials/` | The credential stores: `user_credentials`, `org_credentials` under row-level security, ciphertexts written before the package move |
| `apps/api/test/prisma/platform-*.db.spec.ts` | `platform db sync` installs byte copies whose `_prisma_migrations.checksum` equals the package file's sha256; Prisma's silence about an edited applied migration; the raw-SQL index list equals the catalogue |
| `apps/api/test/db-backup/*.db.spec.ts` | The packaged db-backup slice against real PostgreSQL: cluster primitives for restore, the single-active-run index, the PostgreSQL job-role broker, run/job linkage (its unit specs are in `packages/platform-api/test/db-backup/`) |
| `apps/api/test/tenancy/` | Row-level security (#725): `rls-isolation` (two organizations, an ordinary role the suite creates, `FORCE` on: scoped reads, writes and raw SQL never cross, an unscoped client fails closed, the system client sees both, concurrent scoped transactions never mix), `rls-coverage` (every `org` model has RLS forced and a listed policy; no unclassified `org_id`), `storage-org-isolation` (the real storage service answers 404 across organizations for the same user), `rls-overhead` (prints the per-query cost) |
| `apps/api/test/db-backup/db-backup-rls.db.spec.ts` | A dump and restore with RLS forced carry every row of every organization (exact counts), for the engine's dump, the broker's minted role and the CLI's node-side dump, with both negative controls |

Each file's header comment names what it proves and its measured wall-clock
time.

### Support code

- `apps/api/test/jobs/db-test-support.ts`
  - `resolveDbSuite(name)` returns `{ describeWithDb, dbReachable }`.
    `describeWithDb` is `describe` when a TCP probe reaches
    `POSTGRES_HOST:POSTGRES_PORT`, otherwise `describe.skip` with one warning.
    `npm run test:db` without a database therefore skips cleanly.
  - `createDbClient()` builds a `PrismaClient` from `POSTGRES_*`, ignoring the
    `DATABASE_URL` that `.env.test` also sets. It carries the `app.rls_bypass`
    startup option, so a fixture sees and writes every organization's rows even
    when the role is ordinary (see below).
  - `createDbServices()` builds the application's real `PrismaService` (tenant
    client, `forOrg` / `runInOrg`) and `PrismaSystemService` against the same
    database, for a service under test whose constructor takes them;
    `defaultOrgId(client)` is the organization to hang fixture rows on.
- `apps/api/test/helpers/rls-database.helper.ts` builds a migrated database
  owned by its own **ordinary** role (`NOSUPERUSER NOBYPASSRLS`), because
  row-level security is inert for a superuser: `createRlsDatabase(label)`
  returns the tenant and system pools, an administrator session
  (`admin(fn)`, bypass on, the ground truth), `createSibling` (a restore
  target) and `destroy()`; `seedTwoOrgs(db)` seeds two organizations;
  `rlsServices(db)` builds the real Nest providers over it. A suite that
  proves isolation uses it; it never relies on the shared database's role.
- `apps/api/test/helpers/scratch-database.helper.ts` builds throwaway
  databases for destructive suites: `envFor(db)`, `prismaClientFor(db)`,
  `pgConnectionFor(db)`, `migrateDeploy(db)` (runs the real
  `prisma migrate deploy`), and `engineForConnection(conn)` (a backup engine
  bound to that database only).
- `apps/api/test/helpers/tmp-storage-provider.helper.ts`:
  `TmpDirStorageProvider`, a real filesystem `StorageProvider` so backup
  suites stream actual archive bytes.

### Running them locally

`infra/compose/test.compose.yml` provides a dedicated PostgreSQL 16 on host
port **5433** (database `my_app_test`), matching `apps/api/.env.test`. It
never touches your development database. The suites connect as the ordinary
role **`app`** (password `postgres`), which `postgres-init/10-application-role.sh`
creates and makes the database owner (`NOSUPERUSER NOBYPASSRLS CREATEDB
CREATEROLE`), so row-level security applies to the application's own client;
`postgres` stays the bootstrap superuser for administration. A volume created
before this change keeps the old setup: `docker compose -f
infra/compose/test.compose.yml down -v` and start again.

```bash
# 1. Start the test database
docker compose -f infra/compose/test.compose.yml up -d

# 2. Migrate it (explicit variables win over infra/compose/.env)
POSTGRES_HOST=localhost POSTGRES_PORT=5433 POSTGRES_USER=app \
POSTGRES_PASSWORD=postgres POSTGRES_DB=my_app_test \
  npm run prisma:migrate --workspace=api

# 3. Run the tier
npm run test:db --workspace=api
```

The suites read `POSTGRES_*`, never `DATABASE_URL`. To point them elsewhere,
export `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER`,
`POSTGRES_PASSWORD` and `POSTGRES_DB` before running; exported values win
over `.env.test`. The database must be migrated first: several suites assert
on indexes that exist only in the migration SQL.

The backup and restore suites also shell out to `pg_dump`, `pg_restore` and
`psql`, which must be on `PATH` with a major version compatible with the
server. See [runbooks/postgres-client-version.md](runbooks/postgres-client-version.md).

### Rules for a new `*.db.spec.ts`

1. **Name it `<subject>.db.spec.ts`** and put it beside its siblings. The
   filename alone opts it into `test:db` and out of everything else.
2. **Wrap it in `describeWithDb`** from `resolveDbSuite`, so it skips without
   a database.
3. **Scope every row you create** behind a suite-and-process prefix, for
   example `` `test.claim.${process.pid}.` `` for job types, emails and node
   names. Delete by that prefix in `afterAll`, and in `beforeAll` to clean up
   after a crashed run. The database is shared by every suite.
4. **Assume serial execution.** `test:db` runs `--runInBand` because several
   suites must be the only thing touching the rows they lock.
5. **Never do anything destructive to the shared database.** Rename, drop or
   terminate sessions only on a scratch database from
   `scratch-database.helper.ts`. `database-restore-round-trip.db.spec.ts`
   shows the guard: `assertNeverTheSharedDatabase` throws before any work if
   a derived name could collide with `POSTGRES_DB`.

## API real-GreptimeDB tests

`packages/platform-api/src/telemetry/telemetry.greptime.spec.ts` observes a real
GreptimeDB standalone: the reader/admin user split enforced by the server
itself (not the app's SQL guard), `TelemetryQueryService` end to end (SELECT
wrapping, truncation, multi-statement rejection, server-side SQL errors),
retention (`ALTER DATABASE ... SET 'ttl'`, `SHOW CREATE DATABASE`,
`TelemetryStatusService`), schema discovery and every export format,
including a real Parquet round trip through the child-process helper
(`packages/platform-api/src/telemetry/testing/parquet-child.ts`).

It is excluded from every other Jest script (`test`, `test:db`, `test:all`
all skip it via `testPathIgnorePatterns`/their own `testRegex`) and only runs
under `test:greptime`, which every other Jest script's ignore pattern keeps
out.

### Running it locally

`infra/compose/test.compose.yml`'s `greptime-test` service is a disposable
GreptimeDB standalone with the same three users CI uses (`admin`, `writer`,
`reader`, all `readonly` except `admin`/`writer`), on host ports 14010
(HTTP) and 14013 (PostgreSQL wire):

```bash
# 1. Start it
docker compose -f infra/compose/test.compose.yml up -d greptime-test

# 2. Run the tier
GREPTIME_TEST_URL="postgres://reader:test-reader@localhost:14013/public" \
GREPTIME_TEST_ADMIN_URL="postgres://admin:test-admin@localhost:14013/public" \
  npm run test:greptime --workspace=@marinoscar/platform-api
```

Without `GREPTIME_TEST_URL` every test in the file is skipped — a plain
`npm run test:greptime --workspace=@marinoscar/platform-api` on a machine with no GreptimeDB
running exits cleanly. `GREPTIME_TEST_ADMIN_URL` is optional: without it, the
suite still runs everything that only needs the reader connection (queries,
schema, exports) but skips fixture seeding and the retention test, which need
`ALTER DATABASE` and `CREATE TABLE`/`INSERT`. `GREPTIME_TEST_OUT_DIR` is an
optional directory to save each exported file to, for manual inspection.

### In CI

The `greptime` job (see [CI: what runs when](#ci-what-runs-when)) starts the same image directly with `docker
run`, not a `services:` container: GitHub Actions' `services:` block cannot
pass GreptimeDB the `--user-provider` argument its reader/admin split needs,
so the job starts it as an explicit step and polls its `/health` endpoint
before running the tier.

## Tripwire suites

These suites never hand-list what they check. They discover it (from the Nest
router, the job registry, the seed file, the filesystem), so a new route, job
type, provider SDK import or doc link is covered the moment it exists, with
no edit to the suite.

| Suite | Invariant |
|---|---|
| `apps/api/test/docs-links.spec.ts` | Every relative link in `README.md`, `CLAUDE.md`, `CHANGELOG.md`, `docs/**` and `.claude/agents/*.md`, `AGENTS.md` and nested `AGENTS.md`/`CLAUDE.md`, `.opencode/agents/*.md`, `.claude/skills/**` resolves to a real file (anchors stripped, fenced code ignored) |
| `apps/api/test/ai-assistant-config.spec.ts` | Claude Code and OpenCode config (#983): byte budgets for `AGENTS.md`, nested `AGENTS.md`, `.opencode/agents/*.md` and skills; agent-name parity between `.claude/agents` and `.opencode/agents`; frontmatter and git-deny rules; `CLAUDE.md` imports `@AGENTS.md`; `opencode.json` context cap; the rule headings |
| `apps/api/test/conformance.spec.ts` | One entry for the platform's cross-cutting API invariants, through `runPlatformConformance()`: `cron-enqueue-only` (every `@Cron` only enqueues, except the three permanent exemptions), `on-event-no-io` (no `@OnEvent` body does storage I/O), `doctor-read-only` (every registered Doctor check is read-only), `ai-kill-switch`, `ai-rbac-matrix`, `ai-secret-egress`, `ai-key-policy`, `ai-jobs-server-only`, `ai-no-sdk-leak`, `ai-orchestration-boundary` and `oauth-server`. Each suite's invariant is in [Platform conformance](#platform-conformance) |
| `apps/web/src/__tests__/conformance.test.ts` | The web counterpart, through `runPlatformWebConformance()`: `settings-registry-gates`, `settings-registry-shape`, `settings-ai-cards`, `settings-card-routes` and `settings-route-ownership` |
| `apps/api/test/jobs/job-handlers-contract.spec.ts` | Every job handler the booted registry holds honours the static handler contract (`findJobHandlerContractViolations` of `@marinoscar/platform-api/jobs/testing`): a dotted type, a label, a profile of exactly two numbers inside the ceilings, the node pair both or neither, `ai.*` server-only. Discovered from `JobHandlerRegistry`, never listed |
| `apps/api/test/prisma/user-owned-models.spec.ts` | Every `User` foreign key in the `prisma/schema/` folder is in the user-owned data registry, every registered model and field exists, and every purge policy matches the relation's `onDelete`; and only the files in `raw-sql-allowlist.ts` use `$queryRaw`/`$executeRaw` (or their `Unsafe` variants) under `apps/api/src`, comments and strings ignored, and every listed file still does. The scans run through `@marinoscar/platform-api/testing` (the `userOwnedData` suite of `runPlatformConformance()`, whose rules are proven on synthetic datamodels and fixture sources in the package); the spec keeps the registrations, the schema path, the allowlist and the 23-model pin |
| `npm run db:check` (`smoke` job) | `apps/api/prisma/platform.lock` matches the files and the package: an installed migration is never edited, a released package migration is never rewritten, every package migration is installed. Logic in `packages/platform-db/test/sync/` |
| `npm run db:check:database` (`smoke` job) | Every row of `_prisma_migrations` matches the migration file on disk (Prisma itself never checks this) |
| `npm run db:drift` (`smoke` job) | The migration history replayed in a shadow database equals the schema (`prisma migrate diff --exit-code`), and every raw-SQL index in `packages/platform-db/raw-sql-indexes.json` (plus the lock's `rawSqlIndexes`) exists with its recorded definition |
| `apps/api/test/prisma/platform-db-conformance.spec.ts` (`runDbConformance`, offline) | The package tripwires, `platform.lock` against the files, the app's own `rawSqlIndexes` and `rlsPolicies` against its migration SQL (`app-schema-objects`) and app migrations that collide with or reorder the installed history (`app-migrations`); no database needed |
| `apps/api/test/examples/db/app-extension.db.spec.ts` | `users.metadata` / `organizations.metadata` through `IdentityMetadataService` (concurrent writers, the CHECK), an app table with composite keys to `grants` and its forced row-level security matching the lock, and an app seed step through `seedPlatform(..., { extras })` run twice (`assertSeedIdempotent`) |
| `apps/api/test/prisma/platform-raw-sql-indexes.db.spec.ts` | The partial and expression indexes found in `pg_indexes` equal `raw-sql-indexes.json`, so an unlisted raw-SQL index fails the build |
| `apps/api/test/platform/no-local-core-copies.spec.ts` | Nothing that moved into `@marinoscar/platform-api/core` (registry, principal, exception filter, exceptions, `ErrorDto`, secret cipher) exists again under `apps/api/src/common/`, and no file under `apps/api` imports those paths |
| `apps/api/test/platform/secret-cipher-compat.spec.ts` | Ciphertexts the app's cipher wrote before the move into the package still decrypt (fixed key and fixtures; never regenerate them) |

### Platform conformance

A tripwire that stays in the platform repository stops checking an app the moment the app consumes a package. So the scan of an invariant ships in the package as a conformance suite, and each app runs it from one spec that supplies only its own data. The entry points are `runPlatformConformance()` from `@marinoscar/platform-api/testing` (Jest) and `runPlatformWebConformance()` from `@marinoscar/platform-web/testing` (Vitest); `apps/api/test/conformance.spec.ts` and `apps/web/src/__tests__/conformance.test.ts` are the worked examples. A suite's id is its stable name: the table lists the id, who owns it and what it pins; [the testing README](../packages/platform-api/src/testing/README.md#conformance-suite) has the options.

| Suite id | Registered by | Invariant |
|---|---|---|
| `cron-enqueue-only` | `@marinoscar/platform-api/testing` | Every `@Cron` body enqueues and does none of the work itself, except exactly three argued exemptions (queue rule 1) |
| `on-event-no-io` | `@marinoscar/platform-api/jobs/testing` | No `@OnEvent` body does storage I/O (queue rule 1, listener half) |
| `doctor-read-only` | `@marinoscar/platform-api/doctor/testing` | Every check of the booted app's `DoctorCheckRegistry`, run against a recording Prisma client and a write-failing storage provider, writes no row, job or object, holds no side-effecting "test" service and returns a valid outcome (rule 3 of the check contract); an exemption needs a reason |
| `ai-kill-switch` | `@marinoscar/platform-api/ai/testing` | With `ai.enabled=false` every discovered `/api/ai/*` route except `GET /api/ai/config` answers 403 `AI_DISABLED`, `/api/admin/ai/*` stays reachable, no `ai.*` job reaches a provider (AI rule 4) |
| `ai-rbac-matrix` | `@marinoscar/platform-api/ai/testing` | Every AI route crossed with Admin/Contributor/Viewer/anonymous; the expected permission comes from the route's `@Auth()` metadata and the grant from the seeded role permissions |
| `ai-secret-egress` | `@marinoscar/platform-api/ai/testing` | Sentinel keys never appear in any response, header, log line, audit row, usage row, run row or error body (AI rule 2) |
| `ai-key-policy` | `@marinoscar/platform-api/ai/testing` | The BYOK / org-key resolution rule holds on every inference route, checked on the key the fake provider actually received |
| `ai-jobs-server-only` | `@marinoscar/platform-api/ai/testing` | No `ai.*` job type is node-eligible (AI rule 3) |
| `ai-no-sdk-leak` | `@marinoscar/platform-api/ai/testing` | No provider SDK import outside its adapter directory, none in the app, the web or the contract (AI rule 1) |
| `ai-orchestration-boundary` | `@marinoscar/platform-api/ai/testing` | An orchestration library only under the roots an app allows (the base allows none; a fork that adopts one passes its allowed roots) |
| `host` | `@marinoscar/platform-api/host/testing` | `MaintenanceGuard` is the first `APP_GUARD` in the app's module graph and every other one is listed, with a reason, in `allowedAppGuards` (no global JWT guard); `PlatformHostCoreModule.forRoot()` imported once; the `{ data }` envelope and the exception filter global, once each. Run by `apps/api/test/platform/host-conformance.spec.ts` |
| `oauth-server` | `@marinoscar/platform-api/identity/testing` | The OAuth server holds its invariants over the app's registrations: scopes name registered permissions, resources have known scopes and exclusive prefixes, an `oat_` token is confined to its resource and narrowed by its scopes, session-only and `@Roles`-only routes refuse it, a `401` under a resource carries the discovery challenge, the metadata documents are well formed, and no secret leaves the server. Nine checks run in the unit tier; `secret-egress` needs a real flow and runs from `apps/api/test/identity/oauth/oauth-conformance.db.spec.ts` (the unit entry passes `secretEgress: { skip: 'why' }`) |
| `settings-registry-gates`, `settings-registry-shape`, `settings-ai-cards`, `settings-card-routes`, `settings-route-ownership` | `@marinoscar/platform-web/settings/testing` | The settings registries' shared gate, card shape and permission parity with the API's catalog, AI cards (AI rule 5), card-to-route parity, route ownership (Settings UI Pattern rules 1 and 3) |

A slice's own suites (`identity`, `settings`, `storage`, ...) are listed in the same README table. To add the harness to an app:

```ts
// apps/api/test/conformance.spec.ts
import '@marinoscar/platform-api/ai/testing'; // importing a slice's testing entry REGISTERS its suites
import '@marinoscar/platform-api/jobs/testing';
runPlatformConformance({
  sourceRoots: CRON_SOURCE_ROOTS,
  suites: {
    cronEnqueueOnly: { exempt: EXEMPT, minCronFiles: 14 },
    onEventNoIo: { minListenerFiles: 5 },
    aiKillSwitch: { fixture: aiConformanceFixture }, // how the app boots, see apps/api/test/conformance/ai-fixture.ts
    aiRbacMatrix: { skip: 'This app does not ship the AI slice.' }, // an opt-out needs a reason
  },
});
```

- **Data stays in the app.** The exemption list (each entry argued, more than 40 characters), the vacuity minimums, the fixture that boots the app and the source trees are the app's, so a fourth exemption is still a change to this repository's spec and to the spec of the rule.
- **Nothing is hand-listed or hard-coded.** Routes come from the booted app's OpenAPI document, job types from `JobHandlerRegistry`, roles from the seeded grants, cards from the registries, permission ids from the generated catalog (`apps/api/prisma/catalog/permissions.json`), the web route table from the live `App.tsx`. `packages/platform-api/test/testing/no-hardcoded-paths.spec.ts` fails a suite that names `apps/api/src`, `apps/web/src` or `ai/providers`.
- **Each suite can fail.** Its package tests plant a violation (an ungated AI route, a leaked sentinel, an SDK import outside its adapter, an invented card permission, a route two destinations claim) and assert the suite names it. A suite that cannot fail is not a tripwire.
- **Opt-outs are visible and argued.** `{ skip: 'reason' }` registers a passing `<id>: skipped by the app (<reason>)` test instead of silently running nothing; a skip with no reason, or `false`, and an unknown key in `suites`, throw. The run prints a table of the suites run and skipped.
- **Runner-agnostic where it can be.** The harness imports neither Jest nor Vitest; it uses the global `describe`/`it`/`expect` or a `testApi` you pass. The AI suites that boot the app are Jest-only (they use `jest.fn`) and need `supertest` (an optional peer).
- **Web suites take options.** `runPlatformWebConformance({ suites: { 'my-suite': { ...options } } })` hands the entry to the suite as the third argument of `register(api, context, options)`; `{ skip: 'reason' }` still opts out. `webConformanceSuites.register` throws on a duplicate id.
- **Needs built packages.** Jest resolves `@marinoscar/platform-api/testing` through the package `exports` to `dist/`, so run `npm run build:packages` first (every CI job already does).
- **Package tests** live in `packages/platform-api/test/testing/`, `test/jobs/testing/` and `test/ai/testing/`, and `packages/platform-web/test/settings/testing/`, and run with `npm run test:packages`.

The telemetry slice ships the `telemetry` suite: importing `@marinoscar/platform-api/telemetry/testing` registers it, `apps/api/test/telemetry/telemetry-conformance.spec.ts` runs it, and each check is proved against a deliberately broken fixture in `packages/platform-api/test/telemetry/conformance.spec.ts`. The checks and how to run them are in the [slice README](../packages/platform-api/src/telemetry/README.md#conformance-suite); its web half is `apps/web/src/__tests__/config/telemetryParity.test.ts`.

The identity slice ships the `oauth-server` suite the same way (option key `oauthServer`): importing `@marinoscar/platform-api/identity/testing` registers it, `apps/api/test/conformance.spec.ts` runs the nine checks that need no database, `apps/api/test/identity/oauth/oauth-conformance.db.spec.ts` runs `secret-egress`, `packages/platform-api/test/identity/oauth-server/oauth-conformance.spec.ts` proves each check against a deliberately broken registration, and `apps/api/test/identity/oauth/oauth-e2e.db.spec.ts` is the reference client (discovery from a `401`, CIMD, DCR, a pre-registered confidential client with step-up and reuse detection, loopback). The kit that builds clients, tokens and flows (`createOAuthTestClient`, `mintOAuthTestToken`, `pkcePair`, `runOAuthAuthorizationCodeFlow`) is in the [identity README](../packages/platform-api/src/identity/README.md#oauth-server).

The sharing slice ships the `sharing` suite the same way: importing `@marinoscar/platform-api/sharing/testing` registers it, `apps/api/test/sharing/sharing-conformance.spec.ts` runs it against the reference app, `apps/api/test/examples/sharing/conformance.example.spec.ts` runs it over the worked examples, and `packages/platform-api/test/sharing/conformance.spec.ts` proves each check against a planted violation. The examples themselves (`apps/api/test/examples/sharing/`, `*.db.spec.ts` where row-level security is involved, and `apps/web/src/__tests__/examples/sharing/`) are the compiled, tested reference uses the [slice README](../packages/platform-api/src/sharing/README.md#extension-point-catalog) links; they share records of test-only tables created in `beforeAll`, never a migration.

The migration guards (`db:check`, `db:check:database`, `db:drift`) are npm scripts
rather than Jest suites because they must also run against an app that consumes
the package; they need the built packages (`npm run build:packages`) and, for
the last two, a migrated database. See
[DEVELOPMENT.md](DEVELOPMENT.md#authoring-a-platform-migration).

Related guards in the same spirit: `packages/platform-api/src/ai/core/no-provider-sdk.spec.ts`
(no SDK in `ai/core`), the per-provider `*-sdk-boundary.spec.ts` files,
`apps/api/test/prisma/seed-data.spec.ts` (seed self-consistency without a
database), `apps/api/test/prisma/scoped-access.db.spec.ts` (a user-scoped
client never reaches another user's rows, on a real database), `apps/api/test/openapi/openapi-document.spec.ts` (the generated
document) and `apps/api/test/production-image.spec.ts` (every script an npm
script runs is copied into the production image).

### Testing an extension

The conformance suites check the platform's invariants over your app. A thing you ADD (a Doctor check, a job handler, a suite of your own) has its own kit, called from the spec beside it, so an extension author does not hand-write the contract tests. Each kit uses the real platform code and a double only where a real dependency would need a database or a network.

| You add | Kit (`@marinoscar/platform-api/...`) | Proves | Worked example |
|---|---|---|---|
| A Doctor check | `doctor/testing`: `describeDoctorCheckConformance`, `runDoctorCheck`, `createRecordingPrisma`, `createWriteFailingStorage` | Identity, a guarded run that never throws, a valid outcome, a remedy on `warn` and `fail`, no secret in the result, and **read-only**: the check ran over a Prisma client that records every call and refuses a write, and a storage provider that refuses a write | `apps/api/test/examples/doctor/example-capability.conformance.spec.ts` |
| A job handler | `jobs/testing`: `describeJobHandlerConformance`, `createFakeJobQueue`, `findJobHandlerContractViolations` | The static contract (type, label, a profile of exactly two numbers, the node pair both or neither, `ai.*` server-only); per payload: it settles, it is safe to run twice, it throws on a bad payload, duplicates collapse, `canDelete` is honoured | `apps/api/test/examples/jobs/example-handlers.conformance.spec.ts` |
| A service that enqueues | `jobs/testing`: `createFakeJobQueue().asJobsService()` | The service enqueued the right job; the same work collapses onto one job in flight; the registered handler runs and retries to its budget (no database) | the last block of the same example |
| A conformance suite of your own, API | `testing`: `conformanceSuites.register` and a `declare module` augmentation of `PlatformConformanceSuiteOptions` | The recipe is in [the testing README](../packages/platform-api/src/testing/README.md#adding-a-suite-from-an-app-or-a-package); the android-app slice's `testing/conformance.ts` is the model | `packages/platform-api/src/android-app/testing/conformance.ts` |
| A conformance suite of your own, web | `@marinoscar/platform-web/testing`: `webConformanceSuites.register`, options as the third argument | The recipe is in [the web testing README](../packages/platform-web/src/testing/README.md#adding-a-web-suite-from-an-app-or-a-package) | `apps/web/src/__tests__/examples/testing/app-routes.suite.test.ts` |

Rules for an extension's tests:

- **Cheapest tier first.** A kit run is a unit test: no database, no network. Real-database behaviour of your extension (a lock, a partial index, `ON DELETE`) is still a `*.db.spec.ts`.
- **The app's suite covers you automatically.** `doctor-read-only` runs over every check the booted app registers, and `job-handlers-contract.spec.ts` over every handler, so an extension you forget to test still cannot write from a Doctor run or declare a half node pair. The kit in your own spec is what gives you the behaviour cases (statuses, idempotency) the discovery suites cannot know.
- **Prove the kit can fail.** A suite of your own ships a planted-violation test; the kits' own are in `packages/platform-api/test/doctor/testing/` and `test/jobs/testing/`.
- **Jest and Vitest alike.** The kits take an optional `testApi` (`{ describe, it, expect }`) and default to the runner's globals. The two suites that boot the app (`doctor-read-only` and the AI ones) call `beforeAll` and `afterAll` on those globals.
- **Needs built packages.** Run `npm run build:packages` before the app's Jest run, as for every package subpath.

## API test configuration

`apps/api/test/jest.config.js`:

- `rootDir: '..'`, `roots: ['src/', 'test/']`, `testRegex: '.*\.spec\.ts$'`.
- `setupFilesAfterEnv: test/setup.ts`, `globalTeardown: test/teardown.ts`,
  `testTimeout: 30000`, `testEnvironment: 'node'`.
- Coverage from `src/**/*.ts`, excluding modules, DTOs, `main.ts` and specs.
  There is no API coverage threshold.
- **Transpile only.** ts-jest runs with `isolatedModules: true`, so each file
  is transpiled on its own and nothing is type-checked inside Jest. Type
  errors in specs and helpers are caught by `npm run typecheck --workspace=api`,
  because `apps/api/tsconfig.json` includes `test/**`.
- **No `await import()` in a spec.** Under transpile-only NodeNext it stays a
  real ESM dynamic import, which Jest's CommonJS runtime rejects. Use a
  static import.

## Web tests

Vitest with jsdom, React Testing Library, `@testing-library/user-event` and
MSW. About 160 test files, mostly under `apps/web/src/__tests__/` mirroring
`src/` (`components/`, `pages/`, `hooks/`, `contexts/`, `config/`,
`services/`, `pwa/`), plus a few colocated `__tests__/` folders. The DataTable's own suites live in
`packages/platform-web/test/datatable/`; its layout stubs and conformance suite
are the `@marinoscar/platform-web/datatable/testing` subpath.

### Configuration (`apps/web/vitest.config.ts`)

- `environment: 'jsdom'`, `globals: true`,
  `setupFiles: ./src/__tests__/setup.ts`,
  `include: src/**/*.{test,spec}.{ts,tsx}`.
- Coverage thresholds: 70% lines, branches, functions and statements.
  `src/sw.ts` is excluded (jsdom cannot load a service worker).
- `testTimeout` and `hookTimeout` 20 s (the DataTable suites render full
  grids and run axe).
- Aliases: `@` → `src`, and `virtual:pwa-register/react` → a test double.

### Setup (`src/__tests__/setup.ts`)

- A query-aware `window.matchMedia` driven by `setViewportWidth(px)` /
  `resetViewportWidth()`, so MUI breakpoints (`up('sm')`, `down('sm')`) can
  be tested.
- `ResizeObserver` and `IntersectionObserver` stubs.
- The MSW server: `listen({ onUnhandledRequest: 'warn' })` before all,
  `resetHandlers()` after each, `close()` after all.

### Rendering

`src/__tests__/utils/test-utils.tsx` re-exports Testing Library with
`render` replaced by `renderWithProviders`, which wraps the component in a
`MemoryRouter`, the theme provider, an `AuthContext` value and, optionally,
the AI config context:

```typescript
import { render, screen, mockAdminUser } from '../utils/test-utils';
import UserSettingsHubPage from '../../pages/UserSettingsHubPage';

render(<UserSettingsHubPage />, {
  wrapperOptions: {
    route: '/settings',
    authenticated: true,
    user: mockAdminUser,
    theme: 'dark',
    aiEnabled: true,
  },
});

expect(await screen.findByText('Profile')).toBeInTheDocument();
```

### Mocking the API

Default handlers live in `src/__tests__/mocks/handlers.ts` (response data in
`mocks/data.ts` and `mocks/fixtures/`). Override per test:

```typescript
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';

server.use(
  http.get('/api/auth/me', () => new HttpResponse(null, { status: 500 })),
);
```

### What jsdom cannot see

jsdom has no layout engine: no text wrapping, truncation, overflow or real
widths. Anything that depends on layout belongs in the
[visual regression](#visual-regression) suite.

## CLI tests

`apps/cli` uses Vitest with `environment: 'node'` (deliberately no DOM
globals, so nothing passes in tests that could not work in a terminal).
About 90 test files sit beside the code in `src/**`, including `.test.tsx`
files for the ink screens. Notable ones:

- `src/template-identity.test.ts`: the rename guard; fails if the old product
  name survives anywhere it should not.
- `src/deploy/env-spec.test.ts`: parses `infra/compose/.env.example`. It
  treats every commented `# KEY=value` line as a declared variable, so never
  add illustrative commented assignments to that file.

```bash
npm run test:run --workspace=cli
```

### TUI tests

A TUI screen is tested with the platform's harness, `@marinoscar/platform-cli/tui/testing` (on `ink-testing-library`, an optional peer: add it as a dev dependency). `renderTuiScreen(Screen, { session, selection, appState, theme, columns, params })` mounts the screen in a `TuiAppProvider` in test mode (an in-memory session, never a real CLI config or token) and returns `{ lastFrame, frames, press, type, waitForFrame, nav: { stack }, unmount }`; `renderTuiRoute` mounts the real router at a route (the login gate, the lazy `load`), `renderTuiMenu` asserts a menu tree's visible labels and breadcrumb, and `fakeDaemonFeed` / `fakeEmitterFeed` drive a `DashboardSource` frame by frame. Test a dashboard reducer without ink: call `reduce`, or use a fake feed. Reference screen test: [`about.screen.test.tsx`](../apps/cli/src/examples/about.screen.test.tsx); reference: [the TUI README](../packages/platform-cli/src/tui/README.md#testing).

An app also runs the `tui` conformance suite over its registrations (`runPlatformConformance({ suites: { tui: {} } })`, see [`conformance.test.ts`](../apps/cli/src/conformance.test.ts)): every menu entry opens a registered screen, every section is reachable, no cycles, depth at most 4; every app screen and section loads lazily; importing `@marinoscar/platform-cli/tui` and the app's registration module loads no `ink` (checked in a fresh Node process); labels are non-empty logged in and out; each dashboard reducer leaves a frozen input untouched; each app screen renders at 80, 40 and 24 columns and without colour; and every login-gated entry shows the "not logged in" notice. Each check takes `skip: { '<check>': 'reason' }`.

| Suite id | Registered by | Invariant |
|---|---|---|
| `tui` | `@marinoscar/platform-cli/testing` (`runPlatformConformance`) | The app's TUI registrations are well-formed and its screens render: menu tree, lazy screens, no ink at import, labels, pure dashboard reducers, narrow widths, `NO_COLOR`, the login gate |

## End-to-end tests (Playwright)

`tests/e2e/` is a separate npm package (not a workspace) that drives the real
running application with Playwright.

```
tests/e2e/
├── playwright.config.ts      # baseURL http://localhost:3535, Chromium
├── helpers/auth.helper.ts    # loginAsTestUser, loginAsAdmin/Contributor/Viewer, isLoggedIn, logout
├── fixtures/auth.fixture.ts  # adminPage / viewerPage fixtures
└── specs/                    # auth.spec.ts, example.spec.ts
```

It is not run in CI. Run it against a local stack:

```bash
cd tests/e2e
npm install
npx playwright install chromium
npm test                 # headless
npm run test:headed      # watch the browser
npm run test:ui          # Playwright UI mode
```

Outside CI the config starts the dev stack itself
(`docker compose -f base.compose.yml -f dev.compose.yml up`) and waits for
`/api/health/live`, reusing a stack that is already up. `BASE_URL` overrides
the target.

### Signing in without Google

In development and test the web app serves `/testing/login` and the API
serves `POST /api/auth/test/login`. The page takes an email, a role
(`admin`, `contributor` or `viewer`) and an optional display name; the API
creates or updates that user, issues real tokens and redirects through the
normal `/auth/callback`.

```typescript
import { test, expect } from '../fixtures/auth.fixture';

test('admin reaches Users & Allowlist', async ({ adminPage }) => {
  await adminPage.goto('/admin/users');
  await expect(adminPage).toHaveURL('/admin/settings/users');
});
```

The bypass is absent in production builds and refused when
`NODE_ENV=production`. See
[SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#13-test-authentication-development-only).

`.github/workflows/deploy-e2e.yml` is a different thing: it exercises
`appctl deploy` against real Docker on a simulated VPS.

## Visual regression

`tests/visual/` is a pixel-diff suite for the settings and navigation
surfaces. It exists because jsdom cannot see layout bugs such as a truncated
rail caption or a card grid with the wrong column count.

### How it works

- It screenshots a harness, not the running app. `apps/web/visual/` is a
  separate Vite entry that mounts the real components (`Layout`, the rail,
  the settings hubs) with no API, database or OAuth behind them. Query
  parameters pin the state: `?route=`, `?perms=`, `?roles=`, `?theme=`.
- `tests/visual/support/harness.ts` builds those URLs and provides
  `waitForInter(page)`, which every spec calls after `page.goto()` so no
  screenshot is taken before the Inter webfont loads. The harness uses the
  app's own font file (`apps/web/public/fonts/`).
- `tests/visual/playwright.config.ts` boots only the harness's Vite server
  on port 5183, disables animations, allows at most **4 differing pixels**
  (`maxDiffPixels`, an absolute count) with a pixelmatch `threshold` of 0.05,
  and never retries.
- 26 baselines across 8 spec files, in `tests/visual/specs/*-snapshots/`.
  Most are full-page shots that include the AppBar wordmark, so renaming the
  product changes them.
- The Telemetry Dashboard spec (`telemetry-dashboard.spec.ts`, #579) is the
  one whose page data is screenshotted. It answers the page's `/api` calls
  with fixtures through Playwright's `page.route()`
  (`tests/visual/support/telemetryDashboard.ts`), pins `Date.now()` with
  `page.clock.setFixedTime`, and pins the time zone and locale. Every other
  spec relies on its `/api` fetches failing.

### The pinned browser

Pixel baselines depend on the exact browser build. `@playwright/test` is
pinned to `1.62.1` in `tests/visual/package.json`, and baselines are only
valid when produced in `mcr.microsoft.com/playwright:v1.62.1-noble`, the same
image the CI `visual` job uses. Three places carry that version: the package
pin, `ci.yml`'s `visual` job and `visual-baselines.yml`. Change all three
together.

Always invoke the pinned binary `tests/visual/node_modules/.bin/playwright`,
never `npx playwright`. From the repository root `npx` finds no local
Playwright, downloads the latest one, and loads a second `@playwright/test`
instance, which fails with "Playwright Test did not expect test() to be
called here".

### Regenerating baselines

This is the one canonical command. It runs in the pinned container and
rewrites every baseline:

```bash
REPO=$(git rev-parse --show-toplevel)
docker run --rm --user "$(id -u):$(id -g)" -v "$REPO:$REPO" -w "$REPO" \
  mcr.microsoft.com/playwright:v1.62.1-noble \
  tests/visual/node_modules/.bin/playwright test --config=tests/visual/playwright.config.ts --update-snapshots
```

- Install dependencies first, for Linux: `npm ci` and `npm run build:packages` at the root, and
  `npm ci --prefix tests/visual`. On macOS or Windows the host's native
  binaries (esbuild, Rollup) do not run in the Linux container.
- `--user` keeps `test-results/` and `playwright-report/` owned by you.
- The repository is mounted at its own absolute path so worktree symlinks
  into the main checkout still resolve.
- Drop `--update-snapshots` to verify instead of regenerate.

Without Docker, or on macOS or Windows, use the **Regenerate visual
baselines** workflow (`.github/workflows/visual-baselines.yml`): Actions →
Run workflow → pick your branch. It runs the same command in the same image
and commits the result to the branch (or, with `commit: false`, only uploads
it as an artifact).

- It runs `npm run build:packages` before the suite, as the `visual` job does:
  the harness imports the `@marinoscar/platform-*` packages through their
  `dist/`.
- Its commit is pushed with the workflow's `GITHUB_TOKEN`, which does not start
  other workflows. CI runs again with the branch's next push.

Open every changed PNG before committing. Regenerating to make a red job
green without looking is how a real layout regression gets blessed. A
baseline that changes on a screen your branch did not touch is a finding.

### In CI

The `visual` job (selected by the `visual` flag) runs the same binary without `--update-snapshots` and
uploads `tests/visual/playwright-report/` on every run; the report embeds the
expected, actual and diff images.

## Consumer smoke (packed and published packages)

`tests/consumer-smoke/` installs the six `@marinoscar/platform-*` packages the
way an app outside this repository does and proves they build, boot and render
there. The app tiers above consume the packages through workspace symlinks,
which resolve hoisted `node_modules` and the monorepo's TypeScript settings; a
published tarball has only its `files`, its dependencies and its peers. A
missing `files` entry, a dev-only dependency, a wrong `exports` condition or a
peer installed twice show up only in a clean install.

`tests/consumer-smoke/run.mjs` copies a consumer project (`api/`: Nest 11 +
Fastify, `tsc` with `NodeNext` and decorator metadata; `web/`: Vite 8 + React
19 + MUI 9) to `os.tmpdir()`, points its platform dependencies at the chosen
source, runs `npm install`, `npm run build`, `npm test` and
`scripts/check-single-instance.mjs --root <temp project>`. It is not an npm
workspace and commits no lockfile.

```bash
npm run smoke:consumer                                            # build, pack, api + web
node tests/consumer-smoke/run.mjs --project api --from tarballs <dir>
node tests/consumer-smoke/run.mjs --from registry next --audit-signatures
node tests/consumer-smoke/run.mjs --from release <version>
```

It needs Node 24 (npm 11). What each project asserts, and how a new slice
adds itself: [tests/consumer-smoke/README.md](../tests/consumer-smoke/README.md).
The release side: [release runbook, Consumption smoke](runbooks/release-platform-packages.md#consumption-smoke).

## Mocking OAuth

No test talks to Google.

- **Unit**: `packages/platform-api/test/identity/auth/auth.service.spec.ts` drives
  `handleGoogleLogin` with plain profile objects and a mocked Prisma:
  allowlist denial, identity linking, the transactional user creation and the
  admin bootstrap. `auth.controller.spec.ts` and
  `strategies/google.strategy.spec.ts` cover the controller and strategy.
- **Integration**: `.env.test` provides a dummy `GOOGLE_CLIENT_ID`, so the
  real `GoogleStrategy` registers and `GET /api/auth/google` answers a 302 to
  Google without any network call. `test/auth/oauth.integration.spec.ts`
  checks that redirect, the refresh cookie attributes, and that guard-level
  callback failures redirect with a code from the closed sign-in error set
  ([SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#sign-in-failure-contract)).
  The full callback round trip is skipped there, because it needs a real
  authorization code.
- **Test doubles**: `test/mocks/google-oauth.mock.ts` exports
  `MockGoogleStrategy` (a `passport-custom` strategy named `google` with
  `setMockProfile` / `resetMockProfile`) and `createMockGoogleProfile()`.
  `createTestApp` does not register `MockGoogleStrategy`; a spec that wants a
  canned profile to reach the callback must provide it itself.
- **E2E**: use `/testing/login` ([above](#signing-in-without-google)).

### Fastify and Passport regressions

Several bugs in the Fastify + Passport integration are pinned by tests:

| Behavior | Pinned by |
|---|---|
| The exception filter replies with Fastify's `code()`/`send()`, not Express's `status()`/`json()` | `packages/platform-api/test/core/http-exception.filter.spec.ts` (the filter lives in `@marinoscar/platform-api/core`) |
| `GoogleOAuthGuard` hands Passport the raw request/response and copies `user` back | the OAuth redirect cases in `test/auth/oauth.integration.spec.ts` |
| New users (and the bootstrap admin role) are created in one transaction | `src/auth/auth.service.spec.ts` |
| A sign-in failure redirects with a closed error code, never a message | `src/auth/auth.controller.spec.ts`, `src/auth/filters/google-oauth-exception.filter.spec.ts`, `test/auth/oauth.integration.spec.ts` |

## Writing a new test

| You changed | Write |
|---|---|
| A service, guard, handler, mapper or DTO | A unit spec beside it |
| A controller route (auth, RBAC, validation, envelope) | An `*.integration.spec.ts` in `apps/api/test/<area>/` using `createTestApp` |
| SQL behavior: an index, constraint, lock, raw query or transaction | A `*.db.spec.ts` following the [rules](#rules-for-a-new-dbspects) |
| A job type | A unit spec for the handler; add a `*.db.spec.ts` if it depends on claim or lease behavior |
| A React component, hook or page | A Vitest spec under `apps/web/src/__tests__/` |
| Anything layout-dependent in the shell or settings hubs | A visual spec, then regenerate baselines |
| A CLI command | A Vitest spec beside it in `apps/cli/src/` |

For every new protected route, test at least: 401 without a token, 403
without the permission, and the success path with it. If you change behavior,
add or adjust the test in the same commit or the next one.

Conventions:

- Nested `describe` blocks, test names that state behavior
  (`'returns 403 when the caller lacks users:write'`), Arrange-Act-Assert.
- Test both success and failure paths.
- Reset shared state in `beforeEach` (`resetPrismaMock()`, MSW
  `resetHandlers()` is automatic).
- On the web, query by role, label or text; use `getByTestId` only as a last
  resort; use `userEvent` over `fireEvent`; `await waitFor(...)` for async UI.

## CI: what runs when

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`, nightly
(03:40 UTC) and by hand. A first job, `changes`, runs `scripts/ci/changes.mjs`.
It maps the files a pull request changes to flags, and each job runs only when
its flag is set. Every other job needs only `changes`, so all selected jobs
start at once.

| Job | Runs | Flag |
|---|---|---|
| `api` | `db:compose:check`, typecheck, `prisma:typecheck`, OpenAPI typecheck, dump and Spectral lint | `api` |
| `api-test` (2 shards) | `npm test --workspace=api` | `api` |
| `api-db` (3 shards) | `npm run test:db --workspace=api` on PostgreSQL 16 | `api_db` |
| `smoke` | Build, `prisma:migrate`, `db:check`, `db:check:database`, `db:drift`, seed twice, boot `dist/main.js` | `api_db` |
| `worker-e2e` | The worker cycle e2e (`npm run test:worker-e2e --workspace=api`) | `worker` |
| `greptime` | A GreptimeDB container, then `test:greptime` ([details](#api-real-greptimedb-tests)) | `greptime` |
| `web-test` (6 shards) | `npm run test:run --workspace=web` | `web` |
| `visual` | The [visual suite](#visual-regression) in the pinned Playwright container | `visual` |
| `apps` | Web typecheck, the CLI suite and build, stack-agent | `web`, `cli`, `stack_agent` |
| `infra` | `platform:infra:sync --check`, `nginx -t`, collector config, compose rendering | `infra` |
| `docs` | The docs-links, assistant-config and permission-catalog specs, `check:slices-doc`, the CLI suite, the worker env table test | `docs` |
| `packages-build` | Typecheck and lint of the packages, slice peers, closed lists, slices doc, pack check, smoke imports | `package_checks` |
| `packages-test` | One matrix entry per changed package and its dependents | the generated package matrix |
| `package-docs` | TypeDoc and the README outline | `package_docs` |
| `single-instance` | `npm run check:single-instance` ([DEVELOPMENT.md](DEVELOPMENT.md#single-instance-dependencies)) | `single_instance` |
| `changeset-check` | `changeset status` (pull requests only) | `changeset` |
| `pack-smoke` | The [consumer smoke](#consumer-smoke-packed-and-published-packages) against packed tarballs | `consumer` |
| `starter` | The starter against the tarballs (`db`) and `new-project.mjs create` (`create`) | `starter` |
| `ci-passed` (`CI passed`) | Fails when any selected job failed; a skipped job is fine | always |

Require `CI passed` in branch protection. It is the one check that stays
stable while jobs are added, renamed or skipped.

The Playwright e2e suite is not in CI. `deploy-e2e.yml` and
`visual-baselines.yml` keep their own triggers.

### How change detection works

- `classify(file)` in `scripts/ci/changes.mjs` returns the flags one path selects.
  A change to a platform package selects its dependents (`PACKAGES`,
  `PACKAGE_APP_IMPACT`); a test-only change selects only that package's tests.
- **Safety rule.** A file that matches no rule selects everything. A new
  top-level folder makes CI slower, never blind.
- Pushes to `main`, the nightly schedule and manual runs run every job. Changes
  to `scripts/ci/`, `.github/actions/`, the workflows and the root manifests
  also run everything.
- The run summary lists each flag and the files that set it.

See what a branch would run:

```bash
node scripts/ci/changes.mjs --base origin/main
node scripts/ci/changes.mjs --files apps/web/src/App.tsx   # a given list
node --test scripts/ci/changes.test.mjs                     # the detector's own tests (run first in CI)
```

### Add a rule or a job

1. Add or adjust the path rule in `classify()`, narrow enough that it does not
   swallow unrelated paths.
2. Add a case to `scripts/ci/changes.test.mjs`.
3. For a new job, add a flag to `FLAGS`, gate the job with
   `if: needs.changes.outputs.<flag> == 'true'`, give it `needs: changes` only,
   and add it to `ci-passed`'s `needs`.

### Cache and speed rules

- The `./.github/actions/setup` composite action restores `node_modules`
  (keyed on the lockfile and the runner image) and the packages' `dist/`
  (keyed on the package sources). Use it instead of `npm ci` and
  `npm run build:packages`.
- Never add `on.paths` to `ci.yml`: it would gate every job. Per-job selection
  belongs in `changes.mjs`.
- No serial `needs:` chains between jobs; they run side by side.
- Shard a suite rather than let one job pass about 3 minutes.
- Run a suite in exactly one job and one workflow. Release's `publish-dry-run`
  does not re-run the package tests.

`.github/workflows/release.yml` runs the consumer smoke twice more:
`github-release` on the tarballs it attaches to the GitHub release
`platform-v<version>` (and the api project from the release URLs), and
`registry-smoke` after a real npm publish, with `npm audit signatures`.

## Common issues

| Symptom | Fix |
|---|---|
| `npm run test:db` skips everything with a warning | Nothing listens at `POSTGRES_HOST:POSTGRES_PORT`. Start `infra/compose/test.compose.yml` (port 5433) or export `POSTGRES_*` |
| A `*.db.spec.ts` fails on a missing index or relation | Migrate that database: `npm run prisma:migrate --workspace=api` with the same `POSTGRES_*` |
| Backup/restore suites fail on a version check | `pg_dump` on `PATH` is older than the server; see [runbooks/postgres-client-version.md](runbooks/postgres-client-version.md) |
| "A dynamic import callback was invoked without --experimental-vm-modules" | A spec uses `await import(...)`; use a static import |
| A type error passes `npm test` | Expected; Jest only transpiles. Run `npm run typecheck --workspace=api` |
| An integration spec gets 401 for a user you created | `setupBaseMocks()` clears the mock user registry. Create users after `resetPrismaMock()` and `setupBaseMocks()` |
| A Prisma mock returns `undefined` | Unconfigured calls return `undefined`. Use `mockResolvedValue`; call `mockPrismaTransaction()` for `$transaction` |
| `window.matchMedia is not a function`, or breakpoints misbehave | The setup file did not load, or the viewport changed; use `setViewportWidth()` (reset after each test) |
| MSW does not intercept a request | Check the handler path; look for the `onUnhandledRequest` warning |
| Visual job red after a rename or deliberate UI change | [Regenerate the baselines](#regenerating-baselines), inspect the diff, commit |
| Visual job fails with "did not expect test() to be called here" | Something ran `npx playwright`; use `tests/visual/node_modules/.bin/playwright` |
