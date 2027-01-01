# Runbook: Deploy to a VPS

Use this to take one Ubuntu VPS from nothing to a running, migrated, seeded,
HTTPS deployment with `appctl deploy`, then keep it current, inspect it and
remove it. Audience: the operator who SSHes into the server; every command
runs **on the VPS**. Design and rationale:
[`docs/specs/vps-deploy.md`](../specs/vps-deploy.md). Flags and exit codes:
[`apps/cli/README.md`, "Deploying to a server"](../../apps/cli/README.md#deploying-to-a-server).

Source of truth: `packages/platform-cli/src/engine/deploy/` (`install.ts`, `update.ts`,
`checks/`, `proxy.ts`, `layout.ts`, `journal.ts`, `uninstall.ts`),
`infra/compose/vps.compose.yml`, and `apps/api/prisma/seed.ts`.

## 1. Before you start

**Never run `appctl deploy`, or anything else in this CLI, with `sudo`.**
`sudo` resets `HOME` to `/root`, so `gh` (which stores its credentials under
`$HOME/.config/gh`) is unauthenticated under it, and a private clone fails for
a reason unrelated to the repository. Everything the CLI writes (the clone,
`.env`, the state file, the run journal, the deployment record) must stay
owned by the ordinary account that will run `update` next month. Run from that
account, with it in the `docker` group. The one file that needs root is
`/etc/cron.d/appctl-certbot-renew` (section 10): when an ordinary account
cannot write it, the step prints a loud warning with the exact file content,
and you install it once by hand, as root. The deploy does not fail.

### 1.1 Prerequisites

`appctl deploy doctor` checks all of the following, and running it is the
intended first step — before you've written a line of configuration, before
you've touched the shared proxy, before anything. Don't hand-verify this list
yourself; let doctor do it, and fix whatever it reports.

- An Ubuntu VPS you have root SSH access to.
- Docker Engine, with the **Compose v2 plugin** (`docker compose`, not the
  standalone `docker-compose` v1 binary — see the troubleshooting table).
- git and Node.js on the server, to clone the repository and build `appctl`.
- **The GitHub CLI (`gh`), installed and authenticated, if the repository you
  are deploying is private and you clone it over HTTPS.** `doctor`'s
  `gh-installed`/`gh-authenticated` checks are only `recommended` in general —
  a public repository or an SSH deploy key needs neither — but they **promote
  to `required`** when the resolved repository URL is an HTTPS GitHub URL and
  git is not already credentialed for it, because in that case the clone
  genuinely cannot proceed without it. When it applies, `install` runs `gh
  auth setup-git` once, before the first clone, so `git clone`/`git fetch` pick
  up `gh`'s credentials automatically; it is a plain `git clone` throughout,
  never `gh repo clone`, so an SSH-keyed checkout is unaffected.
- **The shared reverse proxy, either already running or nothing at all.**
  This design's default and recommended shape is a **containerised** proxy —
  one long-lived `nginx:alpine` container, plus the dockerised
  `certbot/certbot` for issuance and renewal — and `install` bootstraps
  that for you the first time it finds neither a running proxy container nor
  an existing compose file at `/opt/infra/proxy` (override with
  `--proxy-root`): it writes a minimal compose project, a default
  ACME-challenge server and a main nginx config sized for long-lived
  streams (section 9.1), creates the shared Docker network if it is missing,
  and brings the proxy up, prompting first (`--bootstrap-proxy` skips the
  prompt for a non-interactive install). **An existing proxy is never
  touched** — a running container, or merely a compose file already sitting in
  that directory, is treated as somebody else's and left exactly alone; if a
  different app on this box got there first, `install` reuses its directories
  without changing anything about how it runs. A **host-mode** proxy (nginx
  and certbot installed and runnable directly on the host) is also supported:
  pass `--proxy-mode host`, or let detection find a working host `nginx`. See
  [`docs/specs/vps-deploy.md`](../specs/vps-deploy.md) for why container mode
  is the default. `doctor`'s
  `certbot-installed` check is `required` only in host mode — in container
  mode, a missing host `certbot` binary is not a problem at all, and `doctor`
  does not fail a correctly configured server over it.
- A DNS **A record** for your domain, already pointing at this server's
  public IP, before you run `install` — the certificate can't be issued
  otherwise, and issuance failures spend real rate-limit budget (section 8).
- An **external PostgreSQL** database, reachable from this server. It does
  **not** have to already exist: `install` will offer to create it (see
  section 2, step 4) when the server is reachable, the credentials
  authenticate, and the only problem is that the named database is absent.
  Any other connection problem is reported as a failure, and nothing is ever
  created silently. This application ships no `db` service
  (`base.compose.yml` deliberately has none), so the PostgreSQL server itself
  (managed or self-hosted) is yours to stand up before you install.
  Have an **administrative login** for it to hand (`postgres`, your provider's
  master user): `install` uses it once to create the dedicated role the API
  runs as, and does not keep it (section 2.1).
  `doctor`'s required `database-role-ordinary` check fails when the login in
  `.env` is a superuser or has `BYPASSRLS`, because row-level security — the
  tenant isolation between organizations — does not apply to either.
- Google OAuth credentials whose **redirect URI matches
  `https://<domain>/api/auth/google/callback`** — the exact domain you're
  about to deploy under, not a placeholder. Alongside the wizard's shape
  check, `install` makes a live, harmless probe
  of the credentials against Google's own token endpoint before it finishes
  (see section 2, step 4), so a mismatched client secret is caught before the
  build, the migration, the certificate and the vhost, not at the first
  user's sign-in attempt.

```bash
appctl deploy doctor
appctl deploy doctor --domain app.example.com
appctl deploy doctor --repo https://github.com/you/your-fork
```

`--repo` checks `gh`'s access to a specific repository URL — useful to run
ahead of time against your fork if you have not yet cloned it on this server.

Nothing is installed, written, or started by `doctor` — it's read-only, so
it's safe to run against a production server at any time, not just before a
first install. Run it plain first; add `--domain` once you know what domain
you're deploying to, which turns on the DNS and certificate checks.

## 2. Installing for the first time

`appctl deploy` has no SSH client and never dials out to a server on your
behalf — you SSH in yourself, with your own credentials, and everything below
runs **on the VPS**.

**Everything in this section also has a screen in `appctl`'s interactive
menu** (run `appctl` with no arguments, in a real terminal, then choose
**Deploy (this server)**), driving the exact same `install`/`update`/`doctor`
pipelines described below rather than a second implementation of them. An
**Advanced** step lets you set the root, proxy root, port, proxy container
and proxy mode — pre-filled with the recorded or default values, one Enter to
keep them. Doctor results are grouped into failed/warnings/passed, each
failure or warning with its remedy shown beneath it. Because the TUI holds
the terminal and cannot prompt you mid-run the way the command line does, the
install/update forms ask the create-database, bootstrap-proxy,
skip-renewal and skip-OAuth-check questions up front, as yes/no fields. While
a deploy runs, the screen shows the run journal's path live; if it fails, it
shows the step that failed, that step's last output lines, and the exact
command to re-run from there (`--resume`, for `install`) — with no secret in
it.

1. **SSH into the VPS.**

2. **Clone the repository you want to deploy** (your fork, if you have one —
   see section 6) and build `appctl` from source:

   ```bash
   git clone <your-repo-url>
   cd <your-checkout>
   npm install --workspace=cli
   npm run build --workspace=cli
   node apps/cli/dist/cli.js deploy doctor
   ```

   You need a real git checkout here, not the standalone `appctl` the
   `curl | bash` installer in the main [CLI README](../../apps/cli/README.md)
   produces — `deploy install` reads its default repository URL and ref from
   *this checkout's own git remote* (section 6), and a standalone install has
   no remote to read. If `~/.local/bin` is already on your `PATH` from an
   earlier `appctl` install, the plain `appctl` command works the same as
   `node apps/cli/dist/cli.js` from here on; this runbook uses `appctl` for
   brevity.

3. **Run `doctor`** (as above) and fix everything it reports before going
   further. A required failure here is cheaper to fix now than mid-install.

4. **Run `install`:**

   ```bash
   appctl deploy install --domain app.example.com
   ```

   This is interactive by default: it walks you through the essential
   environment variables (database credentials, JWT/cookie secrets — offering
   to generate the ones that can be generated, Google OAuth credentials,
   `INITIAL_ADMIN_EMAIL`) with sensible defaults, then runs preflight,
   checkout, environment validation (including the OAuth shape and callback
   checks, and the live credentials probe described above), build,
   migrate, seed, start, health wait, proxy bootstrap (if this box has none),
   database creation (if the database does not yet exist), certificate
   issuance and vhost publish, renewal scheduling, and a final external HTTPS
   verification plus an OAuth sign-in smoke check, printing each step's result
   as it completes. `--domain` is the one required flag; everything else —
   `--root` (default `/opt/infra/apps`), `--proxy-root` (default
   `/opt/infra/proxy`), `--port` (default `3535`; without it, a fresh install
   moves to the next free port when another app holds `3535`, see section 9.2),
   `--proxy-container`, `--proxy-mode` — has a workable default.

   Two steps prompt before acting, and both take a non-interactive opt-in
   flag:
   - **If the configured database does not exist yet**, and everything else
     about the connection checks out, `install` asks whether to create it —
     see the prerequisites section above for exactly which failure this
     covers and which it does not. `--create-database` answers yes without
     asking, for a non-interactive run. Once created, every database check
     runs again against it (so `database-privileges` gives a real answer),
     and declining names `POSTGRES_DB` and the `.env` to correct it in —
     a typo and a not-yet-created database look identical from outside.
     `appctl deploy doctor` never creates anything: it still fails on a
     missing database, with the `createdb` remedy.
   - **If this box has no shared proxy yet**, `install` asks whether to
     bootstrap one — see the prerequisites section above. `--bootstrap-proxy`
     answers yes without asking.
   - **If the database login you enter is a superuser** (or has `BYPASSRLS`),
     `install` asks whether to create a dedicated role and use that instead —
     see section 2.1. `--provision-app-role`
     answers yes without asking, and `--transfer-ownership` consents in
     advance to re-owning a database that already holds data.

   `--skip-oauth-check` skips the live Google credentials probe (a malformed
   client id then only warns, rather than failing) — useful for a test
   deployment using dummy OAuth credentials. `--skip-renewal` opts out of the
   renewal-scheduling step described in section 10.

   For a scripted or first-time-nervous install, add `--staging` (section 8)
   and/or `--non-interactive` (which fails, listing what's unresolved,
   instead of prompting — useful once you already know every value you want
   to pass, or want a `.env` prepared ahead of time).

   **Object storage is deliberately not part of this wizard, or of `.env` at
   all.** A freshly installed deployment boots with no object storage
   configured and answers every upload, avatar, job-artifact and
   database-backup request with a `503` until an administrator signs in and
   configures a provider at `/admin/settings/storage` — which needs no
   restart and no redeploy. See
   [`docs/runbooks/storage-configuration.md`](../runbooks/storage-configuration.md)
   for that first-time setup, done once `install` has finished and you have
   logged in per section 3 below.

5. **Telemetry (OTel Collector + GreptimeDB) ships with every install** — no
   flag needed. The `GREPTIME_*` passwords and `STACK_AGENT_TOKEN` are
   generated as random hex with no prompt, and `GREPTIME_BIND_PG_PORT`
   (default `14003`; the next free port when another app on the box holds it,
   see section 9.2) is where GreptimeDB's PostgreSQL wire protocol is
   published, on `127.0.0.1` only. `--group observability` is still accepted
   on `install`/`update`, as a no-op, for a script that already passes it.
   Nothing is *collected* until an administrator turns `telemetry.enabled` on
   from `/admin/settings/telemetry` — see the
   [telemetry runbook](telemetry.md) for that, for setting retention, for
   (re)deploying the GreptimeDB/collector containers from the admin UI if
   they are ever stopped, and for connecting a BI tool afterward.

6. **If it fails partway through**, fix whatever it reported and run the
   *same command again* — `install` is idempotent, and each step is safe to
   re-run. Add `--resume` to skip straight to the step that failed rather
   than re-checking everything before it.

7. **Once it succeeds**, do not treat a clean `install` as "the site is
   live and correct" until you've done section 3 — the seed does not create
   anyone who can log in.

Full flag reference and exit codes: [`apps/cli/README.md`, "Deploying to a
server"](../../apps/cli/README.md#deploying-to-a-server).

### 2.1 The database login: a dedicated role

The API must not connect as an administrator. **Row-level security does
not apply to a superuser or to a role with `BYPASSRLS`**, so an API running
as one serves every organization's rows to every other organization, with
nothing in the logs. `install` therefore provisions the role the API runs
as, rather than copying into `.env` whatever login you typed:

1. You enter a database login at the `POSTGRES_USER` / `POSTGRES_PASSWORD`
   prompts, as before — an administrative one is fine. (Non-interactively,
   name it with `--admin-user <name>` and put its password in
   `APPCTL_DB_ADMIN_PASSWORD` in the environment, or `DB_ADMIN_PASSWORD` in
   the answers file. **There is no flag for the password**; a flag is
   argv. Then `POSTGRES_USER` / `POSTGRES_PASSWORD` need not be answered.)
2. If that login is a superuser or `BYPASSRLS`, `install` says so and asks
   whether to create a dedicated role (Enter answers yes; `--provision-app-role`
   answers in advance and asks nothing more). At the terminal it then asks for
   the role's name (Enter keeps `<app>_app`) and its password (Enter generates a
   strong one; a typed one needs at least 12 characters). The TUI Install screen
   has the same two optional fields, "app database user" and "app database
   password" (masked), and creates the role by default; "Create no role" and
   "Run as a superuser anyway" opt out. Nothing is changed before every consent
   has been given.
3. It creates the role — named `<app>_app` from the product identity, or
   `--app-db-user <name>` — as `LOGIN NOSUPERUSER NOBYPASSRLS CREATEDB
   CREATEROLE`, with `createrole_self_grant = 'inherit, set'` (PostgreSQL
   16), exactly the role `postgres-init/10-application-role.sh` creates for
   a development volume. `CREATEDB` and `CREATEROLE` are what database
   restore and the worker-node offload broker need.
4. The role's password is **generated** (32 random bytes, URL-safe) unless you
   typed one (at least 12 characters; never a flag), and is sent to the server as a SCRAM-SHA-256 verifier on `psql`'s
   stdin — never in argv, and never as plaintext in the server's statement
   log. **`.env` (mode `0600`) is the only place it is stored.** It is not
   printed, journaled or recorded in the state file; `--show-credentials`
   prints the login once at the end for a password manager.
5. The administrative login is held **in memory for the run only**. It is
   never written to `.env`, the journal, the state file or the answers
   output, and every later step — migrate, seed, the API — runs as the role.
6. If the database already exists, `install` re-owns the database, schema
   `public` and the tables, sequences, enum types, views and functions in it
   to the role with `ALTER ... OWNER TO`, in one transaction. It never uses
   `REASSIGN OWNED BY`, which also moves objects in other databases and at
   the cluster level. **Take a backup first** (`pg_dump`, or your provider's
   snapshot): for a database that holds data `install` prints that
   recommendation and asks for consent (`--transfer-ownership`). If the
   database does not exist yet, the role simply creates it (`--create-database`)
   and owns it from the start.

It is idempotent. Re-running `install`, `--resume`, or `update` finds the
role and reuses the credentials in `.env` — **it does not rotate the
password** — and a resumed run needs no administrator at all.

**An existing role is never taken over silently.** If the role already exists
and the credentials on record do not open it (nothing is on record, or the
password is rejected), `install` refuses, because staging and production of one
fork on one cluster default to the same `<repo>_app` and the second install
must not lock the first out. Choose another role with `--app-db-user`, or — if
the role is this deployment's (an earlier install died between creating it and
writing `.env`) — re-run with `--rotate-app-password`, or answer yes to the
interactive question that names the role. A check that *could not be made*
(a `pg_hba.conf` line, a revoked `CONNECT`, a timeout) is not a wrong password
and never resets one. The recorded password is tried against the application
database, not the maintenance one.

**Order of effects.** Nothing on the server changes before every consent has
been given. The role, its attributes and the ownership come first; the
**password is set last**, after `.env` (atomic, mode `0600`) already holds it.
If the server then refuses the password, `.env` is put back byte for byte; if
the role cannot log in afterwards, `.env` goes back to the previous login when
that was a different one (the administrator still works) and keeps the new
password when the previous one was this very role (its old password is gone).
A resumed install (`--resume`, or the TUI's resume) that names any role choice
reruns `environment`, `validate-environment` and `ensure-database`, so the new
choice takes effect. With `--create-database`, a missing database is not listed
as a blocker beside another validation failure; the error says it will be created.

A role that was created in a run that then failed has no password; re-run with
`--rotate-app-password`. On an unchanged-revision `update` that moves the
login, an api that does not become healthy gets `.env` reverted to the previous
login if it still works, or the error names the login `.env` now holds.

| Flag | What it does |
|---|---|
| `--app-db-user <name>` | The role to provision (default `<app>_app`; letters, digits, `_`, `$`; not `postgres` or `pg_*`). Answers key `APP_DB_USER`; the optional password is the answers key `APP_DB_PASSWORD` (never a flag). |
| `--admin-user <name>` | The administrative login that provisions it, instead of the one entered at the prompt. Answers key `DB_ADMIN_USER`; password in `APPCTL_DB_ADMIN_PASSWORD` or the answers key `DB_ADMIN_PASSWORD`. These keys are removed from the answers and never reach `.env`. |
| `--provision-app-role` | Consent in advance to create the role when the login is privileged (a non-interactive run is otherwise refused); the prompt for it is skipped. |
| `--transfer-ownership` | Consent in advance to change the owner of an existing, non-empty database's objects. |
| `--allow-reduced-role` | Consent in advance to a role the server would not give `CREATEROLE` / `createrole_self_grant` (below). |
| `--skip-role-provisioning` | Create nothing: `POSTGRES_USER` must already be an ordinary role you made, which `database-role-ordinary` then verifies. |
| `--allow-superuser` | Run the API as the privileged login anyway. It says, on screen and in the journal, that **tenant isolation is off**, and is recorded in the deployment state **for that login** so `doctor` reports a choice already made as a warning rather than a failure. The record is dropped as soon as `POSTGRES_USER` is an ordinary role, and never applies to another login. |
| `--rotate-app-password` | Generate a new password for the role, write it to `.env` first, then set it on the server, and (on `update`) restart the API. The role can do this alone; no administrator is needed. It is also how an existing role is taken over (above). |
| `--show-credentials` | Print the generated login once at the end. Never journaled. |

**Managed providers (RDS, Cloud SQL, Azure, ...).** A master user is often
not allowed to give a new role `CREATEROLE` or to set
`createrole_self_grant`. `install` then says which attribute it could not
grant and what stops working without it (worker-node offload cannot mint
per-job roles; restore and node-side dumps cannot use or drop roles the
application creates), leaves the deployment where it was, and proceeds only
with `--allow-reduced-role` (or a yes at the prompt) — it never silently
weakens the role. If the administrator cannot create roles at all, the
error prints the `CREATE ROLE ...` statement (with a `<password>`
placeholder) to run by hand; then re-run with `--skip-role-provisioning`.
`pg_hba.conf` must also admit the new role from this host, not only the
administrator; the error says so when it does not.

**Moving an existing superuser deployment.** Run `appctl deploy doctor`: a
deployment whose `.env` holds a superuser now fails `database-role-ordinary`
and names the fix. Then:

```bash
# Back up first. Then, with the login already in .env acting as the administrator:
appctl deploy update --provision-app-role --transfer-ownership
```

`update` provisions the role, re-owns the database, rewrites `POSTGRES_USER`
and `POSTGRES_PASSWORD` in `.env` with the same atomic writer install uses
(mode `0600` kept), and restarts the API. It asks for the same two consents
interactively; without them, `update` **warns and carries on** — an
unattended `update` from cron must not start failing on a deployment that
predates this — and an update that finds the revision unchanged skips the
check unless one of the role flags is passed, so a cron run stays quiet.
Use `--admin-user` when the login in `.env` should not be the administrator.

To rotate later: `appctl deploy update --rotate-app-password`. To go back
(not recommended): `--allow-superuser`.

**Known limits of the role provisioning.**

- Ownership is moved for tables, partitioned tables, views, materialized
  views, foreign tables, sequences, standalone composite types, enum, domain
  and range types and functions/procedures in schema `public`. Aggregates,
  operators, casts, text-search objects and objects in other schemas are not
  moved; a database that keeps application objects elsewhere needs those
  re-owned by hand (`ALTER ... OWNER TO`).
- A sequence a column owns (`serial`, identity) follows its table; one that is
  still owned by someone else when its table is the role's cannot be re-owned
  alone, so the role is granted `ALL` on it instead.
- An `update` that finds `POSTGRES_USER` is a superuser **warns** and carries
  on: the warning is a journal line and a progress message, so under cron or
  `--json` it is visible in the journal and in `deploy doctor`, not on stdout.
  `--skip-role-provisioning` on a superuser login prints the same warning.
- If a non-superuser administrator has to be able to act as the role to give it
  the database, `install` grants that membership for the transfer and revokes it
  afterwards when it was the one that granted it.

## 3. After install: the first login (do this before anything else)

**A successful `install` does not create an admin user, or any user at
all.** The seed (`apps/api/prisma/seed.ts`) writes an **allowlist row** for
`INITIAL_ADMIN_EMAIL` — the same mechanism the "Access Control: Email
Allowlist" section of the root `CLAUDE.md` describes for local development —
and nothing more. Nobody is an admin, and nobody has an account, until that
exact email address completes Google OAuth login at `https://<domain>`.

If you skip this step and go looking for why the admin panel is empty or why
nobody can do anything privileged, you will not find a bug — you'll find a
correctly-installed application with no users. So:

1. Open `https://<domain>` in a browser.
2. Log in with Google, using the exact address configured as
   `INITIAL_ADMIN_EMAIL` during the environment wizard.
3. This creates the account and grants it the **admin** role, the same
   first-login bootstrap local development relies on.
4. From there, use the admin panel (`/admin/settings/users`, Allowlist tab)
   to add every other address that should be able to log in — the allowlist
   restricts access to pre-authorized emails only, and `INITIAL_ADMIN_EMAIL`
   is the only address the seed adds automatically.

## 4. Checking status and health

```bash
appctl deploy status
appctl deploy status --domain app.example.com
```

`status` reports container state, an immediate `/api/health/ready` poll, a
**separate frontend probe**, and — this is the part worth understanding, not
just running — migration state reported on its own, not inferred from the
health probe.

**`/api/health/ready` returning 200 only proves the app can run `SELECT 1`
against the configured database.** It passes against a completely empty,
unmigrated database exactly as readily as a fully migrated one, because
that's all the underlying check does. Nothing about a green readiness probe
tells you the schema is current. This is precisely why `status` reports
"Migrations: up to date" / "N pending" / "could not be determined" as its own
line, and why the install/update pipelines treat their own migrate step's
exit code — not the later health wait — as the only real evidence a
migration ran.

The frontend gets its own probe for the same kind of reason: the API can
answer every request correctly while the site itself 502s, if the web
container's own nginx and the shared proxy's upstream ever disagree about
which port to talk on (see the troubleshooting table's last row). A single
"healthy: true/false" that only checked the API would hide that class of
failure completely.

```bash
appctl deploy status --json || alert 'deployment unhealthy'
```

Exit codes: `0` serving and schema current, `1` installed but unhealthy, `2`
nothing installed at `--root`. The distinct exit `2` matters for monitoring —
"nothing is installed here" and "something is installed and broken" need
different alerts.

## 5. Updating

```bash
appctl deploy update
```

Fetches, and if the resolved ref's commit has moved, rebuilds, migrates,
re-seeds, restarts, and re-verifies. `update` refuses outright if nothing is
installed at `--root` — run `install` first.

**If the revision hasn't moved, `update` exits `0` and does nothing else** —
no rebuild, no restart, no seed. That's what makes it safe to run
unattended, for example from cron. "Hasn't moved" means the checkout is at the
revision the last *successful* install or update left it at (recorded as
`deployedHead` in `.appctl-deploy.json`). The checkout is moved to the new
revision *before* the build, so after a failed run the next plain `update`
sees a checkout that is ahead of the last good deploy and runs the **whole**
update again (drift check, build, migrate, restart, maintenance-off); you do
not need `--force` to retry once the cause is fixed. A state file written by an
older CLI has no marker and keeps the old rule (an unmoved checkout is up to
date), so after a failure under an old CLI the first retry from the updated CLI
still needs `--force`; the retry after that does not. The one check that runs regardless is
the **edge-config** step (see "The application's nginx after an update" below):

```cron
# Check for a new release every night at 03:00, do nothing if there isn't one
0 3 * * * cd /opt/infra/apps/repo && appctl deploy update --non-interactive >> /var/log/appctl-update.log 2>&1
```

Two behaviors are worth knowing before your first `update`; both are
deliberate:

**The seed re-runs by default, on every update.** `apps/api/prisma/seed.ts`
is entirely upserts, and re-running it is the *only* way a permission or role
row a newer release adds actually reaches a server that was installed
earlier. Skip it, and a release that ships a new permission does nothing on
your server — the feature ships, the permission doesn't exist in your
database, and the first symptom is a confusing 403 with nothing in the logs
pointing at "you needed to re-seed." Pass `--skip-seed`
only if you've hand-edited seeded rows (a role's permission set, say) and
don't want them upserted back to their defaults.

**`update` checks the database role, and warns rather than fails.** If
`POSTGRES_USER` in `.env` is a superuser or has `BYPASSRLS` (a deployment
installed before `install` provisioned a dedicated role), the `database-role`
step says that row-level security is inert and how to fix it, and carries on.
`--provision-app-role` (with `--transfer-ownership` for a database that holds
data) migrates the deployment onto a dedicated role; section 2.1 has the
whole procedure, including `--rotate-app-password`. The check is cheap but not
free, so on a revision that has not moved it runs only when one of the role
flags is passed — and `appctl deploy doctor` flags the deployment either way.

**There is no automatic rollback.** A partly-applied database migration
can't be safely undone by checking out the old application code — that's a
decision that needs a human looking at what actually happened, not a
heuristic guessing at it. On failure, `update` prints the previous revision
and the exact command to redeploy it:

```bash
appctl deploy update --ref <previous-sha> --force
```

`--force` is what makes that command work even though the "ref" you're
moving to is technically older than what's currently checked out — without
it, `update` would see the ref hasn't "moved forward" in the way it expects
and do nothing.

**For a planned update window, pass `--maintenance`.** It wraps the riskiest
part of the update — version, build, migrate, seed, restart — in a
maintenance window: `MAINTENANCE_MODE=true` goes into the deployment's `.env`
before `build` (recreating the `api` container so it takes effect right
away), and comes back out again right after `restart`, once more recreating
`api`. What this buys you: real requests get a controlled `503` for the whole
window instead of whatever the underlying stop/migrate/restart sequence
happens to look like. What it does **not** buy you: the containers
themselves are still briefly down during `migrate`'s own `stop api` and
`restart`'s recreate — that gap exists with or without this flag, and nothing
in the CLI removes it. If the update fails between turning the window on and
turning it back off (a failed build, migration or seed), the deployment is
left in maintenance mode — the same no-automatic-rollback stance as the rest
of this command. You don't have to chase that down by hand: the *next*
`update`, with or without `--maintenance`, always clears a leftover window it
finds, so a stuck window self-heals on the next scheduled run; to clear it
sooner, use `/admin/settings/maintenance` or edit `.env` directly. This uses
the environment-variable break-glass, not the real admin API, because the CLI
has no admin session to call it with — see
[`docs/specs/maintenance-mode.md`](../specs/maintenance-mode.md) for how the
two layers resolve against each other.

Full flag reference: [`apps/cli/README.md`, "Deploying to a
server"](../../apps/cli/README.md#deploying-to-a-server).

## 6. Deploying a fork

You do not need to change anything in this CLI to deploy a fork, and that
property is worth understanding rather than just trusting.

`appctl deploy install`/`update` read the repository URL and ref from **the
checkout you ran them from** (`repo.ts` walks upward from the current
directory looking for `.git`, then reads `git remote get-url origin` and the
current branch) — not from a value hardcoded anywhere in `apps/cli`.
`--repo`/`--ref` override the detected values when you need to, but the
default is always "whatever this checkout points at." The environment
wizard's questions are parsed structurally from **your checkout's own**
`infra/compose/.env.example`, not from a fixed list of field names baked into
the CLI — rename the application, add a new secret, remove an optional
block, switch your default branch to `develop`, and the wizard follows
all of it with no CLI change. The only two places a fork edits by hand are
outside `appctl deploy` entirely: the `bin` field in `apps/cli/package.json`
and `install.sh`'s default clone URL, both documented in the CLI README's
"Renaming this for a fork" section — neither is part of the deploy path.

In practice: clone your fork on the VPS (step 2 of section 2), build `appctl`
from *that* checkout, and run `deploy install` from inside it. It deploys
your fork, at your fork's default branch, asking about your fork's own
environment variables, automatically.

**Where the compose and nginx files come from.** The platform's files under
`infra/` (every `*.compose.yml` the deploy uses, `infra/nginx/` and
`infra/compose/.env.example`) are generated from `@marinoscar/platform-infra`
and committed, so the clone on the server has them without `npm ci`. Before
you push a change that upgrades the package or renames the app, run the sync
and commit what it writes:

```bash
npm run build:packages            # the sync runs the package's built dist/
npm run platform:infra:sync       # renders infra/ and rewrites infra/platform-infra.lock.json
npm run platform:infra:sync -- --check   # what CI runs: exit 1 on a hand edit or a stale lock
```

Never edit a generated file to change your deployment (the check fails, and
the next sync undoes it); add an overlay instead (section 6.2).

### 6.1 Use the published stack-agent image

`vps.compose.yml` builds the `stack-agent` sidecar from source on the server
(`build: apps/stack-agent/Dockerfile`), and `appctl deploy` keeps doing that.
The same sidecar is also published, signed and with an SBOM, as
`ghcr.io/<owner>/<repo>-stack-agent` (owner and repository name lower-cased;
names, tags and verification are in
[container-images.md](container-images.md)). An operator who runs compose by
hand, or a consumer app that should run the platform's stack-agent rather
than build its own copy, can swap the build for that image with an overlay of
its own, layered **after** `vps.compose.yml`:

```yaml
# infra/compose/app.vps.stack-agent-image.compose.yml (yours; not part of the template)
services:
  stack-agent:
    build: !reset null
    image: ghcr.io/<owner>/<repo>-stack-agent:<version>   # or @sha256:<digest>
```

Committed in your app's checkout under that name, `appctl deploy` applies it
after every platform file (section 6.2). To apply it by hand:

```bash
cd infra/compose
docker compose -p <project> \
  -f base.compose.yml -f prod.compose.yml -f telemetry.compose.yml \
  -f vps.compose.yml -f vps.telemetry.compose.yml \
  -f app.vps.stack-agent-image.compose.yml up -d stack-agent
```

Use the deployment's recorded project name for `<project>`
([section 12](#12-the-compose-project-name)) and the same files, in the same
order, that `appctl deploy` uses; the overlay goes last.

`!reset` needs Docker Compose 2.24 or later; without it the merged service
keeps `build:` and compose builds instead of pulling. Everything else about
the service (the socket mount, `DEPLOY_ROOT`, `STACK_AGENT_TOKEN`, read-only
root, no ports) comes from `vps.compose.yml` unchanged. Pin `<version>` to
the platform version your app's `@marinoscar/platform-*` packages are on, and
verify the digest with `cosign verify` before you deploy it
([container-images.md §5](container-images.md#5-verify-a-signature)).

An app started from the starter already has this overlay: the starter ships
`infra/compose/app.vps.stack-agent-image.compose.yml`, because `apps/stack-agent`
exists only in the platform repository and the generated build would fail on
the first deploy (`lstat .../apps/stack-agent: no such file or directory`).
Its tag is the platform version; set it to the new version when you upgrade
the `@marinoscar/platform-*` packages (a starter test checks it).

A file under another name (one that does not match `app.*.compose.yml`) is
not layered by `appctl deploy install`/`update`, so a later `update` would
rebuild the sidecar from source.

### 6.2 Change the stack with an overlay

The deploy's file list (`packages/platform-cli/src/engine/deploy/compose-files.ts`) is the
platform's files in their fixed order, then **your overlays** found in the
checkout's `infra/compose/`, sorted by file name, so an overlay always wins:

```text
base, prod, telemetry, vps, vps.telemetry, app.*.compose.yml
```

| File name | Applied to |
|---|---|
| `app.<name>.compose.yml` | every stack built on `base` (dev, devdb, prod, VPS) |
| `app.prod.<name>.compose.yml` | prod and VPS |
| `app.vps.<name>.compose.yml` | VPS only |
| `app.dev.<name>.compose.yml` | dev and devdb (`appctl init` prints it in its start command) |
| `*.example.compose.yml` | never: documentation (`app.example.compose.yml` ships with the template) |

Two examples, both from the package's tested fixtures:

```yaml
# infra/compose/app.prod.memory-limits.compose.yml: other memory limits
services:
  api:
    deploy:
      resources:
        limits:
          memory: ${API_MEM_LIMIT:-512M}
```

```yaml
# infra/compose/app.vps.no-stack-agent.compose.yml: run without the stack agent
services:
  stack-agent:
    profiles: ["disabled"]
```

Commit the overlay and run `appctl deploy update`. Check the merged result on
the server with the same file list:
`docker compose -p <project> -f base.compose.yml -f prod.compose.yml -f telemetry.compose.yml -f vps.compose.yml -f vps.telemetry.compose.yml -f app.<...>.compose.yml config`.
A variable an overlay reads (`API_MEM_LIMIT`) belongs in
`infra/compose/app.env.example`, so the environment wizard asks for it.

nginx is extended the same way, in `infra/nginx/app.d/`: a route in
`locations/<name>.conf` (an SSE route is
`location /api/<path>/stream { include /etc/nginx/platform/sse-proxy.conf; }`,
which keeps the security headers), maps and upstreams in `http/`, and the
`Permissions-Policy` in `permissions-policy.conf`. The update's edge-config
check compares `nginx.conf` and `csp.conf` only, so after changing a file in
`app.d/` recreate nginx: `docker compose -p <project> <the same -f list> up -d --force-recreate nginx`.
A single-file bind mount of your own into nginx is added to that check with
`registerEdgeConfigFile` (see [Extending](../EXTENDING.md#check-an-app-compose-overlay-a-compose-mode-or-a-single-file-mount)).
Sources the CSP should allow go in `app.d/csp/` instead of a copy of the policy
([Extending](../EXTENDING.md#extend-the-csp-without-copying-it)).
An app that compiles WebAssembly adds `app.d/csp/wasm-unsafe-eval.conf` with `default 1;`, which allows `'wasm-unsafe-eval'` in `script-src` and nothing else.

### 6.3 Stream an app route through the host proxy

<a id="stream-routes"></a>

An SSE route (or any response that must not be buffered) crosses two nginx
hops. A location in `infra/nginx/app.d/locations/` that includes
`platform/sse-proxy.conf` fixes the app's own nginx. The shared host proxy
in front of the stack is configured by this CLI, and it knows only the
platform's three streaming paths (`/api/notifications/stream`,
`/api/ai/responses/stream`, `/api/admin/telemetry/assistant/stream`).
**Every other path falls under `location /` there: buffered, and cut after 60
seconds.** The symptom is a stream that works on `localhost:3535` and arrives in
one lump, or dies mid-answer, only on the VPS.

Declare the path in the app's `src/cli.ts` options:

```ts
createCli({
  ...APP_CLI_OPTIONS,
  proxy: { streamPaths: ['/api/coach/chat/stream', { path: '/api/ai/training/stream', timeoutSeconds: 600 }] },
});
```

commit it and run `appctl deploy update` (the `publish` step rewrites the vhost, and
an update that finds no new commit skips it, so the change ships with a release). The vhost gains one location per path with
`proxy_buffering off`, `proxy_cache off`, `chunked_transfer_encoding off` and
read and send timeouts of one hour (or the `timeoutSeconds` given), the
directives of the platform's own streaming locations. The vhost file is
rewritten and `nginx -t` runs before the proxy reloads, as for any vhost
change.

| Question | Answer |
|---|---|
| Which paths are accepted? | A leading `/`, then letters, digits and `. _ ~ / : @ + , = -`. The path is written into a config shared by every site on the server, so a newline, `;`, quote, brace, `$`, `#`, space or `..` is refused with an error before any file is written. |
| Do I need both hops? | Yes. The `location` in `app.d/locations/` fixes the inner nginx, the declared path fixes the host proxy. |
| How do I see it took effect? | `sudo cat /opt/infra/proxy/nginx/conf.d/<domain>.conf` shows the `location <path>` block; `curl -N https://<domain><path>` streams. |
| Does it change an app that declares nothing? | No. Its vhost is byte-identical to what it was. |

### 6.4 An app whose CLI keeps its own version

<a id="own-cli-version"></a>

Every `install` and `update` asks for the release version (`--app-version`),
writes it into the app's workspace manifests and the lockfile's workspace
entries, and commits it as `chore(release): <version>`. By default that is four
manifests: `apps/api`, `apps/web`, `apps/cli` and `packages/shared`. If your
CLI is versioned on its own (its version is recorded as `appctlVersion` in the
deploy state, in the deploy-info document and in every request's User-Agent,
and you bump it per CLI change), the release must not touch it: a production
`chore(release): 1.2.3` moved such a CLI from 1.10.7 to 1.2.3.

List the manifests the release owns, without `apps/cli`, in the app's
`src/cli.ts` options:

```ts
createCli({
  ...APP_CLI_OPTIONS,
  deploy: { versionedManifests: ['apps/api/package.json', 'apps/web/package.json', 'packages/shared/package.json'] },
});
```

commit it and ship it. The option is read when the CLI is built, so the
`appctl` that runs the deploy must be built from a commit that has it (rebuild
it on the server, as for any CLI change).

| Question | Answer |
|---|---|
| Where is the current version read from? | The **first** listed manifest (`apps/api/package.json` above). The suggested bump and the forward-only check use it (with the version the server runs, [rules](../specs/vps-deploy.md#release-version-rules)), so the CLI's own number never decides the release number. |
| What changes in the commit? | Only the listed manifests and, in `package-lock.json`, only the `version` of the same workspaces. The `apps/cli` manifest and its lockfile entry are byte for byte what they were. The step's journal line names every file written. |
| What is refused? | An empty list, a duplicate, a path with `..` or a leading `/`, an entry that is not a `package.json`, and the root `package.json`. `createCli` throws, so the CLI does not start. |
| Does it change an app that sets nothing? | No. The default is the four manifests. |
| Does `--no-version-bump` still work? | Yes: nothing is written, committed or pushed, and the version stamped into `.env` is the first listed manifest's. |

## 7. Logs

Every `doctor`, `install`, `update`, and `uninstall` run writes two files under
`<deployRoot>/logs/`: a timestamped human-readable `.log` and a matching
machine-readable `.jsonl` (one JSON object per executed subprocess:
`argv`, `cwd`, `exitCode`, `durationMs`, captured `stdout`/`stderr`,
`startedAt`). Both are written mode `0600`, and only the newest ten runs are
kept — older ones are pruned at the start of each new run.

**Every value the CLI knows to be a secret is redacted from both files
before a single byte reaches disk** — whether you typed it during the wizard
or the wizard generated it. This is what makes it safe to attach a `.log` to
a support request or a GitHub issue without a second pass to scrub it by
hand. The honest boundary: redaction is a substring match against *known*
secret values (the ones `env-metadata.ts` or a registered env-spec fragment marks `secret: true`), not a
pattern-based scan of the output — a value your fork's own `.env.example`
introduces with no corresponding metadata entry won't be recognized as a
secret and won't be redacted. If you add a new secret-shaped variable to a
fork, add a `secret: true` entry for it in `env-metadata.ts` so both masking
and log redaction pick it up.

## 8. Using Let's Encrypt staging while you work out the setup

```bash
appctl deploy install --domain app.example.com --staging
```

`--staging` requests a certificate from Let's Encrypt's **staging**
environment instead of production. The certificate it issues won't be
trusted by a real browser, but the whole rest of the pipeline — DNS,
webroot, vhost rendering, `nginx -t` validation, reload — runs identically,
so it's the right way to work out a first install's kinks.

The reason this matters more than it might look: a **failed** production
issuance spends real, shared rate-limit budget — five failures per hostname
per hour, and 50 certificates per registered domain per week, shared with
*every* subdomain on that server, not just this one app. Burn through that
debugging a typo'd DNS record on your first attempt, and you (and anyone else
deploying to the same box) are locked out of real certificates for the rest
of the week. Use `--staging` until `doctor --domain <yours>` and a full
`install --staging` both come back clean, then run `install` again without
the flag for the real certificate — `install` skips issuance entirely when a
usable certificate already exists, so re-running costs nothing if staging
already got you a (test) one.

Treat the first real install on a new box as the first end-to-end test of
the proxy and certificate half. The CI workflow
`.github/workflows/deploy-e2e.yml` exercises install and update on real
Docker, but runs with `--skip-proxy` and `--skip-oauth-check`, so nginx,
certbot and Let's Encrypt are covered by unit tests only.

## 9. Running more than one application on this box

`packages/platform-cli/src/engine/deploy/layout.ts` lays out every deployment at
`<apps-root>/<app-name>/`, with the apps root defaulting to
`/opt/infra/apps`, because the shared-proxy design expects a box to host more
than one application. `--root` has no default: passing neither `--root` nor
`--name` means "figure it out", per the five ranks below.

```bash
appctl deploy list
appctl deploy list --json
```

`deploy list` reads the filesystem only — no git, no Docker, no network — and
reports every
deployment it finds under the apps root, each row's `SOURCE` telling you
whether it came from a proper deployment record (`record`), was reconstructed
from that deployment's own `.env` because no record exists (`inferred` — the
next `update` against it adopts a record, inventing nothing it cannot know),
or exists but could not be parsed by this build (`unreadable`). A commit shown
as `-` is not a bug; it means nothing recorded one, and `deploy list` will
never shell out to `git` to go find it (a seven-app host would cost fourteen
subprocesses for one inventory, and fail differently for each one).

**What counts as a deployment matters for `update`.** A directory only counts as a deployment when it has a git
checkout at `<root>/repo` **and** a readable `.env` — deliberately **not**
"has a state file." A deployment whose state file was lost — the record
deleted, the disk half-recovered from a snapshot, whatever the cause — is
still a deployment: `update` works on it and adopts a fresh record rather than
telling you, from inside a directory that is visibly serving traffic, to go
run `install` instead.

**Every subcommand — not only `list` — resolves which deployment it acts on
through the same five-rank order** (`layout.ts`'s `locateApp`, called from
`install`, `update`, `status`, `doctor`, `certs` and `uninstall` alike):

1. `--root <dir>` — an explicit path. Not required to already exist:
   `install` legitimately names one that doesn't yet.
2. `--name <app>` — an explicit name, resolved under `--apps-root`
   (`/opt/infra/apps` by default). Still outranks the next two, so `--name
   other` run from inside `myapp/` means `other`.
3. **The deployment your current directory is standing inside** — walking
   upward, bounded strictly inside the apps root. This is the rank that
   matters day to day: `cd` into a deployment and every command (barring
   `install`, which has nothing to stand inside yet) figures out which one
   you mean with no flag at all.
4. The sole deployment under the apps root, if there is exactly one.
5. Refusal — **naming every candidate** it found, never guessing between
   them. `doctor` and `install` are the two exceptions here: since their
   whole job includes the case where nothing is installed yet, an
   unresolvable rank 5 for either of them quietly falls back to the apps
   root itself, rather than refusing outright.

On a host with only one application, rank 4 (or rank 3, once you `cd` into
the deployment) resolves it with no flag. On a host with more than one, pass
`--name <app>` or `--root <path>` explicitly, or simply run the command from
inside the deployment's own directory.

### 9.1 Connection limits for streaming (SSE)

Every server-sent-event stream (`/api/notifications/stream`, one per open
tab, and the AI and telemetry assistant streams) holds **two** connections in
each nginx it passes through, for its whole lifetime: one to the client, one
upstream. On this box a stream passes through two nginx instances: the shared
proxy, which carries the streams of **every** application on the host, and
the application's own `nginx` container. nginx's stock
`worker_connections 1024` lets one worker carry about 500 streams; past that,
the error log says `worker_connections are not enough` and new requests fail.

The application's `infra/nginx/nginx.conf` sets `worker_connections 16384`
and `worker_rlimit_nofile 65536`, and `base.compose.yml` gives the `nginx` and
`api` containers a `nofile` ulimit of 65536 (the descriptor limit has to allow
what nginx asks for). A shared proxy that `install` **creates** gets the same
limits: a managed `nginx/nginx.conf` in the proxy root, mounted over the
image's own, plus the same ulimit in its `compose.yml`. A proxy that already
existed is never rewritten, because other applications share it, so raise its
limits by hand as shown below.

**Check** (container mode; in host mode drop the `docker exec <proxy-container>`
prefix, and read a worker's limit with
`grep 'open files' /proc/$(pgrep -f 'nginx: worker' | head -1)/limits` instead of `ulimit`):

```bash
docker exec <proxy-container> sh -c 'ulimit -n'              # expect 65536
docker exec <proxy-container> nginx -T 2>/dev/null | grep -E 'worker_(connections|rlimit_nofile)'
```

For the application's own nginx, from `<root>/repo/infra/compose`, with the
deployment's recorded project name (section 12):

```bash
docker compose -p <project> -f base.compose.yml -f prod.compose.yml -f vps.compose.yml config | grep -A3 ulimits
docker compose -p <project> -f base.compose.yml -f prod.compose.yml -f vps.compose.yml exec nginx sh -c 'ulimit -n'
docker compose -p <project> -f base.compose.yml -f prod.compose.yml -f vps.compose.yml exec nginx nginx -T 2>/dev/null | grep worker_
```

**The application's nginx after an update.** `nginx.conf` and `csp.conf` are
bind-mounted into the container as single files, and a running container keeps
reading the old file after `git` replaces it (a single-file mount pins the
inode, not the path). So `update` **recreates** nginx after a changed run
rather than restarting it, and on **every** run, changed or not, its
`edge-config` step compares the `sha256sum` of both files inside the running
nginx with the checkout's. On a mismatch, or when nginx is not running, it
recreates only nginx (`up -d --no-deps --force-recreate nginx`) once and checks
again; if the container still reads different bytes, `update` fails with the
manual command, because the cause is then a mount or an override, not a stale
inode. When everything matches the step costs one `exec`. If the checks above
still show 1024, recreate it explicitly:

```bash
docker compose -p <project> -f base.compose.yml -f prod.compose.yml -f vps.compose.yml up -d --no-deps --force-recreate nginx
```

**An existing shared proxy, container mode.** Do this in a quiet window:
recreating the proxy drops every application's open connections for a moment.
In the proxy root (`/opt/infra/proxy` by default):

1. Save the main config the container runs today, then edit it:
   ```bash
   docker exec <proxy-container> cat /etc/nginx/nginx.conf > nginx/nginx.conf
   ```
   Add `worker_rlimit_nofile 65536;` beside `worker_processes`, set
   `worker_connections 16384;` and `multi_accept on;` in `events { }`, and keep
   `include /etc/nginx/conf.d/*.conf;` in `http { }`. (A proxy created by a
   current `install` already has exactly this file.)
2. In the proxy's `compose.yml`, add to the nginx service:
   ```yaml
       ulimits:
         nofile:
           soft: 65536
           hard: 65536
   ```
   and the volume line `- ./nginx/nginx.conf:/etc/nginx/nginx.conf:ro`.
3. Validate the new main config before swapping it in, with the same mounts:
   ```bash
   docker run --rm -v "$PWD/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" \
     -v "$PWD/nginx/conf.d:/etc/nginx/conf.d:ro" -v "$PWD/nginx/snippets:/etc/nginx/snippets:ro" \
     -v "$PWD/letsencrypt:/etc/letsencrypt:ro" nginx:alpine nginx -t
   ```
4. Recreate the proxy and check it: `docker compose up -d`, then
   `docker exec <proxy-container> nginx -t` and the checks above. If the
   proxy's compose project belongs to something other than this CLI, make the
   same change in whatever owns it.

**An existing shared proxy, host mode.** Edit `/etc/nginx/nginx.conf`: add
`worker_rlimit_nofile 65536;` in the main context and set
`worker_connections 16384;` in `events { }`. Then `sudo nginx -t` and
`sudo systemctl reload nginx` (a reload starts new workers with the new limits;
no connection is dropped). If the error log then reports
`setrlimit(RLIMIT_NOFILE, 65536) failed`, raise the unit's own limit with a
systemd override (`sudo systemctl edit nginx`, `[Service]` `LimitNOFILE=65536`)
and restart nginx instead of reloading it.

### 9.2 Host ports are picked, not shared

Every application publishes the same defaults on the host: `APP_BIND_PORT=3535`
(nginx, which the shared proxy forwards to) and `GREPTIME_BIND_PG_PORT=14003`
(the telemetry store's PostgreSQL port, `127.0.0.1` only). On a box with more than
one application they cannot all have them, so the CLI picks a free port
whenever it **writes** a value for one of these variables, and says so:

```text
Picked a free host port: GREPTIME_BIND_PG_PORT=14004 (14003 is held by evopath-greptimedb-1)
```

- **Free** means no container in any state is configured to publish it, nothing
  listens on it, and no other variable of the same run has it. The search starts
  at the default and walks up (200 ports at most), so the first app on a box keeps
  `3535` and `14003`, and a default that is free prints nothing.
- **`install`** decides every such variable you did not set yourself. `APP_BIND_PORT`
  follows `--port` when you pass it (and the preflight still fails if that port
  is taken); without `--port` it is picked from `3535`, and the `.env`, the
  deployment record, the proxy vhost and the health probe all use the chosen
  port. Running `install --reinstall` or `--resume` over an existing `.env`
  keeps `APP_BIND_PORT` and every value it already has, and decides only the keys
  it lacks.
- **`update`** decides only a key it is **adding** to `.env`, for example the
  telemetry port on a deployment created before the telemetry stack existed.
- **An existing value is never moved**, because a tunnel, a BI tool or a
  firewall rule may depend on it. If a port in your `.env` is later taken by
  another app, `update` stops at `stack-ports-free` before touching a container
  and names the variable to change (section "Troubleshooting").

To change a port later, edit the variable in
`<deploy-root>/repo/infra/compose/.env` (for example `GREPTIME_BIND_PG_PORT=14103`)
and re-run `appctl deploy update --force`. `APP_BIND_PORT` is also carried by
the deployment record and the proxy vhost, so change it with
`appctl deploy install --reinstall --port <new port>` (the other values in your
`.env` are kept). The ports in use on the box are visible with
`docker ps --format '{{.Names}}\t{{.Ports}}'`.

## 10. Inspecting and renewing the certificate directly

```bash
appctl deploy certs
appctl deploy certs --renew
```

With no flags, `certs` reports the certificate's expiry and remaining days and
changes nothing — safe to run at any time, including from a monitoring
script. `--renew` renews **only when the certificate is inside its renewal
window** (30 days of expiry); Let's Encrypt allows just 5 *duplicate*
certificates per week, and a command that reissued on every invocation would
burn through that budget during one debugging session, at exactly the moment
a real renewal is needed. `--force` overrides the window and is deliberately
not implied by `--renew` alone. An expiry that cannot be read is reported as
exactly that, `expiry unreadable`, never silently treated as "not due" —
assuming a certificate is healthy is how one quietly expires.

Every call — with or without `--renew` — also probes `<domain>:443` live and
compares the fingerprint of the certificate the proxy is actually serving
against the one on disk, the exact problem section 10.2 below describes: a
renewal that never reached the proxy leaves the old certificate served,
indefinitely, on a server whose files all look correct. Neither the expiry
report above (it only ever reads the file) nor the ordinary health checks
(they never go through TLS at all) can catch this, which is why the probe
runs unconditionally rather than only under `--renew`. A mismatch prints the
exact remedy command for this deployment's configured proxy runtime — the
same command section 10.2 gives.

Exit codes mirror `status`: `0` for a report, or a successful renewal, with
the served certificate matching disk; `1` when the certificate is due or
expired and `--renew` was not passed, when a renewal ran but the proxy's
reload afterward failed, **or when the proxy is serving a certificate that
does not match the one on disk** (so a cron wrapper notices any of the
three); `2` when nothing is installed at `--root`. `--domain` defaults to the
domain recorded for the deployment; `--email` defaults to
`INITIAL_ADMIN_EMAIL` read from that deployment's own `.env`.

### 10.1 Renewal is scheduled automatically, but only when nothing else owns it

`install`/`update` do not simply add a renewal schedule on every run — the
proxy is shared with every other application on the box, so a second
schedule renewing the same certificates is not redundancy, it is a race that
also spends a rate-limit budget shared by every subdomain on the server.
Each run asks a single question first — **who, if anyone, already renews
here?** — and acts on the answer, in this order of precedence:

1. **A central renewal script** already covers this box (a cron line, in
   root's crontab, `/etc/crontab` or `/etc/cron.d/*`, running an existing
   file that itself invokes `certbot ... renew`) → **nothing is scheduled**,
   and the run says so.
2. **An enabled `certbot.timer`** (systemd) → likewise, nothing is
   scheduled.
3. **Any other cron entry** invoking `certbot ... renew` directly → likewise.
4. **Nothing renews yet** → `install`/`update` write
   `/etc/cron.d/appctl-certbot-renew`, a twice-daily entry that runs
   `certbot renew` and then validates and reloads the proxy — the reload is
   the point of writing this file at all, not an afterthought: nginx only
   reads certificates when it loads its configuration, so a renewal that
   writes a new certificate to disk without a reload leaves the **old** one
   served until it expires, on a server whose files all look correct.

**A host `certbot.timer` does not count as an owner when the proxy is
containerised.** A host-mode timer renews the host's own `/etc/letsencrypt`,
which is not the tree a containerised proxy reads its certificates from at
all (that proxy's `/etc/letsencrypt` is `<proxyRoot>/letsencrypt`, bind-mounted
in) — so a host timer renewing host state has renewed nothing this proxy will
ever serve. `doctor`'s `certificate-renewal` check reports such a mechanism
so it is never silently lost from the diagnosis, but does not treat it as
covering this deployment. `--skip-renewal` opts out of this step entirely,
if you would rather manage renewal yourself.

### 10.2 The served certificate can lag the one on disk

A certificate renewed on disk is not the same thing as a certificate being
**served** — until the proxy reloads, it keeps answering with the old one,
right up to its expiry, on a server whose files all look correct. `doctor`'s
`certificate-served` check compares the certificate the proxy actually
presents on the wire against the one on disk and warns when disk is newer.
The remedy is one line, and is exactly what the automatic renewal above
already runs after every scheduled renewal:

```bash
docker exec <proxy-container> nginx -t && docker exec <proxy-container> nginx -s reload
```

(drop the `docker exec <container>` prefix in host mode). If you see this
warning on a deployment where renewal is scheduled by something *other* than
`appctl`, it usually means that other mechanism renews but does not reload —
worth fixing at the source, not just running the command above once.

If a domain shows a certificate or SSL warning in a browser after a deploy,
`appctl deploy certs --domain <domain>` is the command that tells you whether
this is the cause, and names the exact remedy — see section 10 above, which
now probes the served certificate on every call, not only under `--renew`.

## 11. Removing a deployment

```bash
appctl deploy uninstall --dry-run
appctl deploy uninstall
```

**Always run `--dry-run` first.** It prints exactly what would be removed and
what would be kept, without touching anything — nobody can consent to a
number they were not shown, and that inventory is what every confirmation
below is *about*.

`uninstall` stops the stack, then removes the clone, the run logs, the
`deploy-info` directory, the `.env`, and the deployment record. It **always**
refuses to touch four things, because every one of them is shared with every
other application on this host, not owned by this one:

- the shared Docker network,
- the shared proxy container,
- the TLS certificate — Let's Encrypt allows only 5 duplicate certificates per
  week, and keeping the existing one is what makes a later reinstall possible
  at all,
- the per-host certificate renewal cron entry/timer — it renews every
  application's certificate, not just this one.

Two further, opt-in extras each need their **own** flag *and* a typed
confirmation of that resource's **own real name** — never a generic word like
`DELETE` — specifically so that confirming one can never authorize the other:

- `--purge-storage --confirm-bucket <bucket-name>` deletes every object this
  application ever wrote to object storage. Because the bucket and its
  credential live in the runtime-configurable `storage` system-settings
  namespace and an encrypted database row, not in `.env`, this
  purge runs **inside the built api image** —
  `docker compose run --rm --no-deps api npm run storage:purge -- --confirm
  --bucket <name>` — the same reason the CLI cannot itself decrypt that
  credential to check the typed name against it: only the running application
  can. See
  [`docs/specs/storage-providers.md`](../specs/storage-providers.md). This
  step runs **before** the stack and the clone are torn down, because it
  needs the application's own image and configuration to do its job; if it
  fails, `uninstall` stops and removes nothing rather than leaving you
  uncertain whether your bucket was emptied. "Every object this application
  ever wrote" means every object under a registered storage key prefix (the
  platform's and the app's own; see
  [`docs/specs/storage-providers.md`](../specs/storage-providers.md#4-extending-it-in-a-fork));
  anything else in the bucket is left alone.
- `--drop-database --confirm-database <database-name>` drops the
  application's PostgreSQL database once the stack has stopped: confirmation
  first, then the optional storage purge, then `compose down -v`, then the
  drop, then vhost and file removal. The drop itself runs `psql` in a
  throwaway `postgres:16-alpine` container on `--network host`, with the
  password passed by name through the environment (never argv),
  `PGSSLMODE=require` added when `POSTGRES_SSL=true`, and `PGCONNECT_TIMEOUT=5` so an
  unreachable host fails fast rather than hanging the uninstall. It tries a
  plain `DROP DATABASE` first; only if that reports `object_in_use` does it
  terminate *that database's own* backends and try again (never every backend
  on the server) — see `database-drop.ts`'s header for why `DROP DATABASE
  WITH (FORCE)` was rejected. On success it prints `Dropped database <name>
  (terminated N session(s)).`, always naming the count so a killed session is
  never silent. The role connecting must own the database, or be superuser.
  If the drop fails, `uninstall` stops with an error saying the database was
  **not** dropped: the stack stays stopped, but the checkout, `.env`, vhost
  and state file are all kept (they hold the credentials a retry needs), so
  re-running the same command picks up where it left off. A database that
  lives *inside* the compose stack itself (the `devdb` overlay,
  `POSTGRES_HOST=db`) cannot be dropped this way — `down -v` removes its
  volume before the drop ever runs, so the drop fails loudly; re-run without
  `--drop-database` in that case.

## 12. The compose project name

Every `docker compose` invocation this CLI makes runs under an explicit
`-p <project>`. Without it, Compose derives the project name from the compose
file's directory — `compose`, for every deployment on the box, because they
all resolve `infra/compose` — so a second application's `up -d` fights the
first one's containers over the same project. `install` gives a **fresh**
deployment its own project name (the deployment's directory name). The name
is **recorded** in the deployment record and never re-derived. A deployment
whose record has no project (or only the legacy `compose`) is checked against
Docker before `update`, `status` and `doctor`: the project its running
containers belong to is recorded, so an older install under an app-named
project is no longer mistaken for `compose`. Do not try to "fix" an older deployment by hand-editing anything
to give it a new project name: Compose would then see no existing containers
under that new name and build a **parallel** stack that collides with the
still-running old one on the same bind port. If you ever see two stacks
fighting over one port on a box with only one application installed, this is
the first thing to check — `deploy status`'s container list will show it.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| `X is already taken. Use Y or another version above Z.` | The version given (`--app-version`, or typed in the TUI) equals the version in the code to deploy or the version the server runs. Nothing was changed. | Use `Y` or a higher number, or give none and take the automatic one ([rules](../specs/vps-deploy.md#release-version-rules)). |
| `X is older than Z. Use Y or another version above Z.` | The version given is below one of those two. Nothing was changed. | As above. A release never moves the number backwards. |
| Certificate issuance fails during `install` | The domain's DNS doesn't actually point at this server. | `doctor --domain <domain>` runs `dns-resolves` and `dns-points-here` specifically for this — the failure names both addresses (what the domain resolves to, and what this server's own address is) so a CDN or a stale record is obvious at a glance. |
| Login redirects loop, or Google rejects the callback | `GOOGLE_CALLBACK_URL` disagrees with the domain you're actually serving. | `GOOGLE_CALLBACK_URL` is **derived automatically** from the domain you gave during install (`https://<domain>/api/auth/google/callback`) unless you deliberately overrode it in the wizard's `--all` review. If you're seeing this, something overrode the derived value — check the deployed `.env` and either fix it there or re-run the wizard for that key. |
| `database-role-ordinary` fails, or the Doctor reports `db.rls_role` | `POSTGRES_USER` is a superuser or has `BYPASSRLS`, so row-level security is inert. | During `install`: answer yes to "Create a dedicated ordinary database user for the app?" (the TUI Install screen does this by default), or re-run `appctl deploy install --provision-app-role --create-database`; `--resume` is fine, because a role choice reruns the environment, validate-environment and ensure-database steps. On an existing deployment: `appctl deploy update --provision-app-role --transfer-ownership` (back up first). See section 2.1. |
| Validate the environment fails: `<login>` is a superuser and BYPASSRLS | The database login you entered can bypass row-level security, and no role choice was made. | Answer yes to the dedicated-user prompt (or pass `--provision-app-role`), or opt out with `--skip-role-provisioning` (you supply an ordinary role) or `--allow-superuser` (tenant isolation off). See section 2.1. |
| Migration step succeeds, but the app can't connect to the database afterward | `POSTGRES_PASSWORD` contains a URL-reserved character (`@`, `:`, `/`, `#`). | The API and the `prisma:*` scripts percent-encode the password when they build the database URL, so this points at a hand-built connection string or an out-of-date checkout. Update the checkout (`appctl deploy update`), or choose a password without those characters. |
| `install`/`doctor` reports the loopback port is already in use, by something that isn't this deployment | Another app on the same VPS is already bound to that port. A fresh install without `--port` picks a free port by itself (section 9.2), so this appears when `--port` named the taken port, or for a deployment that already has an `APP_BIND_PORT`. | Pick a different port for this app with `--port` during install (`--reinstall` for an existing deployment), or stop whatever's holding the port. `doctor`'s `bind-port-free` check is written to *not* flag this app's own already-running nginx as a conflict: it recognises the owner by the deployment's recorded compose project, falling back to the folder name only when none is known. A failure here means it's genuinely something else. |
| `doctor`/`update` refuses the port, naming the deployment's own `<app>-nginx-1` | The deployment was installed by an older CLI under an app-named compose project and recorded none, so the check looked for `compose-nginx-1`. | Current CLIs ask Docker which project the containers run under and record it (previous state kept as `.appctl-deploy.json.bak`) before `update`, `status` and `doctor`; run one of them. If the engine warns that the answer is ambiguous, or on an older CLI, read the label with `docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' <app>-nginx-1` and set `composeProject` to it in `<deploy-root>/.appctl-deploy.json`. |
| `update` or `install` stops with `stack-ports-free`, or the stack started and failed with `Bind for 127.0.0.1:<port> failed: port is already allocated` (usually `14003`, greptimedb) | A host port the stack publishes, other than the bind port, is held by a container of another compose project (a leftover of this folder, or another app on the same VPS, whose telemetry stack defaults to the same `GREPTIME_BIND_PG_PORT`) or by a process outside Docker. `bind-port-owner` only looks at the bind port. The check asks `docker compose config --format json` for every published port before anything is built, so a current CLI stops before it touches the running stack. | Read the failure: it names the port, the service, the holder and the fix. For another app or a process: set the variable it names to a free port in `<deploy-root>/repo/infra/compose/.env` (for example `GREPTIME_BIND_PG_PORT=14103`), or stop the holder, then re-run `update`. For a leftover of this folder under another project: if that project is the live stack set `composeProject` to it in `<deploy-root>/.appctl-deploy.json`, otherwise remove it with the printed `docker ps -aq --filter label=com.docker.compose.project=<project> --filter label=com.docker.compose.project.working_dir=<dir> \| xargs -r docker rm -f`. A stopped leftover only warns while this stack's own container holds the port. Neither the check nor the CLI removes anything. A key the `.env` did not have yet would not have stopped here: the CLI gives it a free port when it writes it (section 9.2); a value that is already in the `.env` is never moved, so it is yours to change. On an older CLI the stack is already half recreated: free the port the same way and run `update --force`. |
| Repeated `install` attempts start failing with a rate-limit error from Let's Encrypt | You burned the hourly/weekly certificate budget on earlier failed attempts (section 8). | Wait — retrying immediately makes it worse. Use `--staging` for everything except the attempt you actually intend to keep. |
| `docker compose` commands fail as if the command doesn't exist, or behave unexpectedly | The standalone `docker-compose` **v1** binary is installed instead of the Compose **v2 plugin** (`docker compose`, no hyphen). | `doctor`'s `docker-compose-v2` check catches this directly. Install the v2 plugin per Docker's current documentation; v1 is not a supported substitute anywhere in this pipeline. |
| `status`/health checks show the API healthy, but the site itself returns 502 | The web container's own nginx and the shared proxy's upstream port have drifted out of agreement. | This is why `status` probes the frontend **separately** from `/api/health/ready` — an API-only health check would show green while the site is down. A stock deployment is guarded by a test asserting these two ports agree; if you've modified `apps/web/nginx.conf` or `infra/nginx/nginx.conf` in a fork, check that they still match. |
| Under many open tabs, new requests fail and the nginx error log says `worker_connections are not enough` (or `Too many open files`) | Each SSE stream holds two nginx connections for its lifetime, and the proxy is still on the stock 1024 connections, or its container's `nofile` limit is too low for `worker_rlimit_nofile`. | Check and raise the limits on the shared proxy and the application's nginx: section 9.1. |
| The site serves an expired (or about-to-expire) certificate even though `certs` reports it was renewed | The certificate on disk was renewed, but the proxy was never reloaded, so it is still serving the old one. | `doctor`'s `certificate-served` check catches exactly this by comparing the certificate on the wire against the one on disk. The remedy is one line: `docker exec <proxy-container> nginx -t && docker exec <proxy-container> nginx -s reload` (drop the `docker exec` prefix in host mode) — see section 10. |
| `git clone`/`git fetch` fails with an authentication prompt or error partway through `install`, against a private repository | The repository URL is an HTTPS GitHub URL, and neither `gh` nor another git credential helper is set up for it. | Install and log in with the GitHub CLI (`gh auth login`) before running `install` — `doctor`'s `gh-installed`/`gh-authenticated` checks catch this ahead of time and are `required` in exactly this situation. An SSH deploy key is unaffected either way; `gh` is only ever a credential source for HTTPS. |
| `update` fails at `Build images` with `required variable STACK_AGENT_TOKEN is missing a value` (or another `required variable ... is missing a value`) | The CLI on the server is **older than the revision** being deployed. The CLI is installed and updated separately from the application (`/opt/infra/cli/<repo>` or `~/.appctl/app`, not the deployment's `repo/` checkout), and only a CLI that knows the new required variable generates it in the `.env` during `update`. An older CLI starts the build with no value and compose refuses. The same refusal appears if the key was deleted from `infra/compose/.env`. | **Update the CLI first, then retry.** Re-run the installer (`curl -fsSL .../install.sh \| bash`, or `bash install.sh` from a clone) or, for an app whose bootstrap script provides it, `bash bootstrap-vps.sh --repo <owner>/<name> --update`, then `appctl deploy update`. The failed run happened under the old CLI, which recorded no `deployedHead`, so that first retry still needs `--force` (the checkout did not move, and without the marker an unmoved checkout counts as up to date); later retries after a failure do not. A current CLI prints this explanation itself. Stopgap without updating the CLI: add the key to `infra/compose/.env` by hand (`STACK_AGENT_TOKEN=$(openssl rand -hex 32)`), then retry with the old CLI **and `--force`**, which that CLI needs because it still treats the already-fetched checkout as "up to date". |
| The seed step fails during `install`/`update` with `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory` | Fixed as of this version. Earlier, the seed's `ts-node` invocation fully type-checked `prisma/seed.ts`/`seed-data.ts` against the generated Prisma Client types at runtime, which could exceed the api container's 512M memory cap as the schema grew. | Update to a version carrying the fix (`apps/api/prisma.config.ts`'s seed command runs with `--transpile-only`) and re-run `update`. That type-check now runs separately, in CI, via `npm run prisma:typecheck --workspace=api`. |

## Summary checklist

- [ ] Never running `appctl` with `sudo` — the ordinary operator account owns every file it writes
- [ ] `appctl deploy doctor` run clean (or only recommended warnings) before starting
- [ ] `gh` installed and authenticated (`gh auth login`), if deploying a private repository over HTTPS
- [ ] The shared proxy either already running (container or host), or nothing at all — `install` bootstraps a fresh container-mode proxy for you and never touches an existing one
- [ ] DNS A record for the domain points at this server, confirmed by `doctor --domain <domain>`
- [ ] On a host with more than one application, an explicit `--root` passed to every command except `deploy list`
- [ ] Google OAuth redirect URI matches `https://<domain>/api/auth/google/callback` exactly, and the live credentials probe (or `--skip-oauth-check`) passes
- [ ] External PostgreSQL reachable, with credentials `doctor`/`install`'s environment validation accepts — the database itself may not exist yet, `install` will offer to create it
- [ ] An administrative login for that PostgreSQL to hand — `install` uses it once to create the dedicated role the API runs as (its name and password are optional: asked at the terminal or in the TUI fields, generated if blank; or supply your own ordinary role with `--skip-role-provisioning`)
- [ ] First install run with `--staging` if this is a new domain or a first attempt on this server
- [ ] `appctl deploy install --domain <domain>` completed, including the external HTTPS verification step
- [ ] Logged in at `https://<domain>` as `INITIAL_ADMIN_EMAIL` — this, not the seed, is what creates the admin account
- [ ] Additional users added to the allowlist from the admin panel
- [ ] `appctl deploy status` reports healthy, with migrations "up to date," not just the readiness probe green
- [ ] `appctl deploy update` scheduled (cron or otherwise) if this server should track new releases automatically
- [ ] Certificate renewal confirmed owned by *something* — `install`'s own report (section 10) names which mechanism, and `doctor`'s `certificate-renewal`/`certificate-served` checks catch a gap or an un-reloaded renewal later
- [ ] `<deployRoot>/logs/` reviewed for anything unexpected if any step above didn't go as described
