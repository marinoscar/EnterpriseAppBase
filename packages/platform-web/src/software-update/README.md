# @marinoscar/platform-web/software-update

The software update UI (story #1233, epic #1228), on `@marinoscar/platform-api/software-update`'s routes (`/api/admin/software-update`) and `@marinoscar/platform-contract/software-update`'s shapes. `/headless` holds the client (`createSoftwareUpdateApi`), the hooks (the status, the form, the run history, "Check for updates", start and cancel, and the progress of one run through the API's own restart) and the slice in words (status labels, run error explanations, the restart test, durations, log lines, ref and version checks). `/ui` holds `SoftwareUpdatePage`, the update wizard, the run view and the admin card as data. It depends on the `core` and `datatable` slices (`packages/platform-slices.json`).

## Purpose and scope

Let an administrator update the deployed application from the admin UI, with the same choices as the terminal UI of `deploy update`:
- **Current version.** The deployed version, commit, ref and deploy time, and whether the host update runner is installed (with its CLI name and version as a tooltip, and "runs as <user>" when `runner.json` records it). Without a runner the page shows the copyable `sudo env "PATH=$PATH" <cli> deploy runner install`; on a deployment with no update spool or runner secret it says to run the CLI's `deploy update` once, and Update stays disabled.
- **Check for updates.** Asks the host runner (`POST /check`) and waits for its answer (re-reading the status until `lastCheck.runId` is the request's, up to two minutes): up to date, or N commits behind on the tracked ref, the latest tags and the suggested version; or the check's error.
- **The wizard** (a Dialog with a Stepper, full screen on phones): Version (a ref, empty to follow the tracked branch, checked with the contract's `isValidUpdateRef`; the app version, prefilled; "Don't bump the version"), Options (a switch per `form.options`, and "Back up the database first", disabled with the reason when no backup can be taken), Review (a summary and the typed word `UPDATE`). A refusal (400, 409) shows inside the dialog.
- **The version is checked before the other steps.** While typing, it is judged by the contract's `releaseVersionProblem` against the higher of the deployed version and the `versionFloor` of a check of the chosen ref. Next on the Version step checks that ref (`POST /check` with the ref; every second, at most 30 seconds; a check of the same ref from the last minute is reused; skipped with "Don't bump the version"):
  - a version that is taken or too old keeps the person on the step, with the reason under the field and "Use <version>";
  - a suggestion nobody edited is replaced when a fresher one exists;
  - a ref the remote does not have (`UNKNOWN_REF`) is an error on the ref field;
  - any other failure, a timeout or an older runner (no `versionFloor`) does not block: Review says the version could not be checked in advance.

  A higher major number gets a note, not an error. Editing the step, or closing the dialog, ends the wait. If `POST /runs` still answers `SOFTWARE_UPDATE_VERSION_NOT_NEWER`, the wizard returns to the version field with the API's sentence.
- **Progress.** The run's status, elapsed time, a progress bar over the steps, each step with its state icon, duration and detail, the current progress line, and a live log (the last 2000 events), read every 2 seconds while the run is active and the tab visible. An update recreates the API container partway through: while requests get no answer, or a 502, 503 or 504, a banner says the server is restarting and the view keeps reconnecting, backing off to 5 seconds. Cancel asks first.
- **Result.** Succeeded: "Updated from A to B" (or "Already up to date"), the duration and the copyable journal path. Failed, lost or cancelled: the error code explained in plain words and, when the run has a roll-back plan, "Roll back", which opens the wizard with the plan's ref and "Rebuild even when nothing moved" on.
- **History.** Every run, newest first, server-paginated: started, status, from → to, requested by, duration. A run's Started cell (or its View row action) shows it in the run view.

Not here: the spool, the runner, the reconciler and the notifications (`@marinoscar/platform-api/software-update`, `@marinoscar/platform-cli`), the wire shapes (`@marinoscar/platform-contract/software-update`), and the app's registry entry and route (the app owns its registries).

## Install and peer dependencies

Ships inside `@marinoscar/platform-web`; import it by its subpaths:

```ts
import { createSoftwareUpdateApi, useSoftwareUpdateRunProgress } from '@marinoscar/platform-web/software-update/headless';
import { SoftwareUpdatePage, softwareUpdateAdminSections } from '@marinoscar/platform-web/software-update/ui';
```

`/ui` needs `react`, `@mui/material`, `@mui/icons-material`, and through the `datatable` slice the optional peer `@mui/x-data-grid`. `/headless` needs `react` only.

## Quick start

The reference app appends the card to its Operations section and routes the page ([`apps/web/src/config/adminSections.tsx`](../../../../apps/web/src/config/adminSections.tsx), [`apps/web/src/App.tsx`](../../../../apps/web/src/App.tsx)):

```tsx
// adminSections.tsx, Operations (appended)
cards: [...webhooksAdminSections.operations, ...softwareUpdateAdminSections.operations],

const SoftwareUpdatePage = lazy(() => import('@marinoscar/platform-web/software-update/ui'));
<Route path="/admin/settings/software-update" element={
  <RequirePermission permission="software_update:read"><SoftwareUpdatePage /></RequirePermission>
} />
```

## Configuration

| Option | Type | Default | Meaning |
|---|---|---|---|
| `SoftwareUpdatePage` `slots` | `SoftwareUpdatePageSlots` | none | The page-slot contract (`Header`, `BeforeContent`, `Sections`, `AfterContent`) |
| `SoftwareUpdatePage` `statusPollMs` | `number` | `15000` | How often the status is re-read while no run is shown (picks up a run started from the CLI or an API client); `0` never |
| `SoftwareUpdatePage` `runPollMs` | `number` | `2000` | The progress view's poll period |
| `SoftwareUpdatePage` `checkPollMs` | `number` | `2000`, and `1000` in the wizard | How often "Check for updates" and the wizard's version check re-read the status while waiting |
| `useSoftwareUpdateRunProgress` `options` | `{ intervalMs?, maxBackoffMs?, logLimit? }` | 2 s, 5 s, 2000 | The poll period, the longest back-off while the server restarts, and how many events to keep |
| `useSoftwareUpdateCheck` `options` | `{ pollMs?, timeoutMs? }` | 2 s, 120 s | The wait for the runner's answer |
| `useSoftwareUpdateCheck` `check(input)` | `{ ref?, signal? }` | the tracked ref | The ref to look at, and a signal that ends the wait (resolves null, no error) |
| `SoftwareUpdateWizard` `deployedVersion`, `lastCheck` | `string`, `CheckResult` | none | What the version is judged against while typing |
| `SoftwareUpdateWizard` `checkVersion` | `(input: { ref?, signal }) => Promise<CheckResult \| null>` | none | The check on Next, e.g. `useSoftwareUpdateCheck({ pollMs: 1000, timeoutMs: 30000 }).check`; without it Next asks nobody |
| `SoftwareUpdateWizard` `errorCode` | `string` | none | `useSoftwareUpdateActions().errorCode`, so a refused version shows on its field |

## Extension-point catalog

The extension ladder and a recipe per extension: [docs/EXTENDING.md](../../../../docs/EXTENDING.md).

| Name | Kind | Signature | When to use | Stability | Example |
|---|---|---|---|---|---|
| `createSoftwareUpdateApi` | hook | `createSoftwareUpdateApi(api: PlatformApiClient): SoftwareUpdateApi` | Call the software update routes outside the hooks | experimental | [example](../../../../apps/web/src/__tests__/pages/Admin/SoftwareUpdatePage.wire.test.tsx) |
| `SoftwareUpdatePage` | component | `SoftwareUpdatePage(props?: SoftwareUpdatePageProps): ReactElement` | Route the Software update page | experimental | [example](../../../../apps/web/src/App.tsx) |
| `SoftwareUpdatePageSlots` | slot | `PageSlotsBase` | Add a notice or a section, or replace the header, without a fork | experimental | [example](../../../../apps/web/src/__tests__/pages/Admin/SoftwareUpdatePage.wire.test.tsx) |
| `SoftwareUpdateWizard` | component | `SoftwareUpdateWizard(props: { open; form; backup; trackedRef?; deployedVersion?; lastCheck?; checkVersion?; initial?; pending?; error?; errorCode?; onSubmit; onClose }): ReactElement` | The update form on a page of your own | experimental | [example](../../../../apps/web/src/__tests__/pages/Admin/SoftwareUpdatePage.wire.test.tsx) |
| `SoftwareUpdateRunView` | component | `SoftwareUpdateRunView(props: { runId; fallbackSteps?; canWrite; onRollback?; onFinished?; onClose?; pollIntervalMs? }): ReactElement` | Follow one run (progress, log, result) on a page of your own | experimental | [example](../../../../apps/web/src/__tests__/pages/Admin/SoftwareUpdatePage.wire.test.tsx) |
| `softwareUpdateAdminSections` | component | `{ operations: readonly SoftwareUpdateSettingsCard[] }` | The Operations card (`software_update:read`) | experimental | [example](../../../../apps/web/src/config/adminSections.tsx) |

## Data

None. The UI reads and writes `/api/admin/software-update`; it stores nothing in the browser. The history table keeps its layout through the datatable slice's preferences (`tableId` `software-update-runs`).

## Permissions and settings

Reads need `software_update:read`, writes (check, start, cancel) `software_update:write`: the exact strings the controller enforces, system permissions granted to the `admin` role, and every route also requires the `admin` role. The card declares `software_update:read` and carries no `feature`. The page draws Check for updates, Update, Cancel and Roll back only for a holder of `software_update:write`, and says "(read-only)" in its heading otherwise. That only hides controls: the API enforces every permission, validates the wizard's body again (confirmation word, ref, version) and decides whether an update may start. It reads no setting.

## UI

- **Pages.** `SoftwareUpdatePage` at `/admin/settings/software-update` (the `Operations` group).
- **Page slots.** The packaged-page slot contract (`PageSlotsBase`, [Page slots](../core/README.md#page-slots)): `Header` (gets `{ title, description, readOnly, actions: null }`), `BeforeContent`, `Sections` (`top` and `bottom`) and `AfterContent`. With no slot the markup is the page's own.
- **Phones.** The version facts take two columns, the buttons stack, the wizard opens full screen, and the history draws its card list below 600 px.
- **Words, not colour.** Run statuses are labelled chips; each step's icon carries its state as its accessible name, and the state is repeated in text.
- **Accessibility.** Buttons are at least 44 px high, dialogs are labelled, the log is a `role="log"` region, the restart banner and "Checking this version…" are `role="status"` regions, a version or ref error is tied to its field, which takes the focus, and the progress bar names how many steps finished.

## Infra

None in the browser. The deployment needs the host runner (installed by `deploy install`/`deploy update`, or by hand with `sudo env "PATH=$PATH" <cli> deploy runner install`) and the update spool mount; see `@marinoscar/platform-api/software-update`.

## Observability

None client-side. The API audits `software_update:start`, `:cancel` and `:check`, and notifies the requester when a run ends.

## Security notes

- The browser never runs anything on the host: it posts a request the API signs and drops into the spool, and the host runner verifies it.
- The wizard checks the ref and version only to report a mistake early; the API validates every body again.
- No key, secret or token is handled by this slice; log lines arrive redacted by the runner.

## Conformance suite

None of its own. The app's registry tests (`apps/web/src/__tests__/config/settingsCards.test.ts`) pin the card's group, position and permission string, and the web conformance suites (`settings-registry-shape`, `settings-card-routes`) check that its path is routed under the permission it declares and that the permission is in the API's catalog.

## Upgrade notes

The wizard checks the version on its first step, and `softwareUpdateVersionError` refuses a suffix such as `-rc.1`, as the deploy does. An app that mounts `SoftwareUpdateWizard` itself passes `deployedVersion`, `lastCheck`, `checkVersion` and `errorCode` to get the check.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Runner not installed" | No `runner.json` in the spool | Run `sudo env "PATH=$PATH" <cli> deploy runner install` on the host |
| "Software update is not configured" | The API has no `UPDATE_SPOOL_DIR` mount or `UPDATE_RUNNER_SECRET` | Run the CLI's `deploy update` once on the host |
| A run fails with "did not pick the request up" | The runner's systemd path unit is not active | Check the unit on the host, then start again |
| The restart banner stays up | The API did not come back after the update recreated it | Check the containers on the host; the run's journal path shows where it stopped |
| The backup switch is disabled | No backup can be taken (the reason is shown) | Set up database backups, or update without one |

## Links

- [Package README](../../README.md)
- [Contract: software update](../../../platform-contract/src/software-update/README.md)
- [API: software update](../../../platform-api/src/software-update/README.md)
- [Platform packages spec](../../../../docs/specs/platform-packages.md)
- [Package documentation standard](../../../../docs/PACKAGES.md)
