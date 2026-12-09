# @marinoscar/platform-contract/software-update

The wire contract of the software update slice (epic #1228, story #1229): the signed request the API drops into the host spool, the files the host runner writes back (`status.json`, `events.jsonl`, `check.json`, `runner.json`) and every admin route under `/api/admin/software-update`, as zod schemas with their inferred types, plus the zod-free values (`constants.ts`): the update step list, the form options, the run, runner, step and event state lists, the git-ref check, `canonicalJson` and the limits. `@marinoscar/platform-api/software-update` wraps the schemas as DTOs, `@marinoscar/platform-web/software-update` reads the types and lists, and the CLI's host runner imports the constants and schemas to verify and answer requests. It depends on no other slice (`packages/platform-slices.json`).

## Purpose and scope

One definition of what crosses the spool and the wire, so the API's validation, the runner's strict parse and the web form cannot drift. The request payload is strict: an unknown key is rejected, so a CLI-only option (`rotateAppPassword`, `allowSuperuser`, ...; `UPDATE_CLI_ONLY_OPTIONS`) can never be smuggled through a signed request. `canonicalJson` is the one serialisation both sides sign.

Not here: the HMAC itself (each side uses `node:crypto`, so the web can import this package), the runner, the routes and the page.

## Install and peer dependencies

Ships inside `@marinoscar/platform-contract`; import it by its subpath:

```ts
import { canonicalJson, SOFTWARE_UPDATE_CONFIRMATION, startSoftwareUpdateRequestSchema } from '@marinoscar/platform-contract/software-update';
import type { SoftwareUpdateRun } from '@marinoscar/platform-contract/software-update';
```

None beyond the package's own peer, `zod` (`^4.4.3`).

## Quick start

```ts
import { createHmac } from 'node:crypto';
import { canonicalJson, runnerRequestPayloadSchema } from '@marinoscar/platform-contract/software-update';

const payload = runnerRequestPayloadSchema.parse(candidate);
const sig = createHmac('sha256', secret).update(canonicalJson(payload)).digest('hex');
```

## Configuration

None. Schemas and constants take no options.

## Extension-point catalog

None. The shapes are the contract of the spool and the routes; a fork does not widen them. The option list is deliberately a closed subset of `deploy update`'s flags.

The extension ladder and a recipe per extension: [docs/EXTENDING.md](../../../../docs/EXTENDING.md).

## Data

No tables. Dates are ISO strings. `UPDATE_STEPS` lists only the built-in steps of `deploy update`; steps an app registers appear in a run's `steps` when the runner starts them (or from the pipeline's full list, when the runner can describe it).

## Permissions and settings

None declared here. The routes carrying these shapes are gated by `software_update:read` and `software_update:write` (system scope, `admin`).

## UI

None. The page is `@marinoscar/platform-web/software-update/ui`.

## Infra

None.

## Observability

None. The package emits nothing at run time.

## Security notes

The signature is an HMAC-SHA256 over `canonicalJson(payload)` (64 hex characters) made with `UPDATE_RUNNER_SECRET`, which only the deployment's `.env` holds. The runner also refuses an `issuedAt` older than `RUNNER_REQUEST_MAX_AGE_MS` and a `runId` it has already run. `isValidUpdateRef` rejects a leading `-`, `..`, `@{` and a trailing `.lock`, so a ref can never be read as a git option or revision expression. No schema carries a secret.

## Conformance suite

None of its own. The API slice's and the CLI's specs pin the step ids against `UPDATE_STEP_IDS` and the options against `UPDATE_TOGGLES`.

## Upgrade notes

New in this version.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The runner rejects a request as `INVALID_REQUEST` | The payload has a key the strict schema does not know | Build it from `runnerRequestPayloadSchema`; do not add keys |
| `INVALID_SIGNATURE` for a correct secret | The signer used `JSON.stringify` rather than `canonicalJson` | Sign `canonicalJson(payload)` |

## Links

- [Package README](../../README.md)
- [Contract conventions](../../../../docs/PACKAGES.md#contract-conventions)
