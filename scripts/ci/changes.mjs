#!/usr/bin/env node
// =============================================================================
// CI change detection: which jobs of .github/workflows/ci.yml a change needs
// =============================================================================
//
// `node scripts/ci/changes.mjs --base <ref> [--head <ref>]` lists the files the
// change touches (`git diff --name-only base head`) and maps each one to the CI
// jobs that can be affected by it. `--all` (pushes to main, the nightly run, a
// manual run) selects every job. `--files a,b,c` maps a given list instead of
// asking git (used by the tests and handy locally).
//
// Output: one `key=value` line per job flag (and `pkg_matrix`, the package
// test shards to run, as JSON) written to $GITHUB_OUTPUT when set, plus a
// table in $GITHUB_STEP_SUMMARY. Without those variables it prints the result.
//
// THE SAFETY RULE: a file that matches no rule selects EVERYTHING. A new
// top-level folder or an unexpected file therefore makes CI slower, never
// blind. To make such a change cheap, add a rule below (and a case to
// changes.test.mjs); never widen a rule to swallow unrelated paths.
//
// Rules are documented for humans in docs/TESTING.md ("CI: what runs when").
// =============================================================================

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Every job flag the workflow reads, in display order. */
export const FLAGS = [
  'api', // apps/api typecheck, OpenAPI, the Jest suite
  'api_db', // migrations, drift, the real-Postgres tier, seed, boot smoke
  'worker', // worker cycle e2e (compiled API + packaged node CLI)
  'greptime', // the real-GreptimeDB telemetry specs
  'web', // apps/web typecheck and the Vitest suite
  'visual', // pixel regression (Playwright)
  'cli', // apps/cli (and the repository script tests that live in it)
  'stack_agent', // apps/stack-agent
  'infra', // generated infra lock, nginx -t, compose render, collector config
  'docs', // documentation tripwires (links, assistant config, generated docs)
  'package_checks', // package build, typecheck, lint, peers, closed lists, pack
  'package_docs', // TypeDoc validation + README outline of the packages
  'single_instance', // one copy of each single-instance dependency
  'changeset', // a platform change carries a changeset (pull requests)
  'consumer', // packed tarballs installed into minimal consumer apps
  'starter', // starter/ against the packed tarballs, and `create`
];

/** The platform packages, their test shards and the packages that import them. */
export const PACKAGES = {
  contract: { shards: 1, dependents: ['api', 'web', 'cli'] },
  'ai-providers': { shards: 1, dependents: ['api'] },
  api: { shards: 4, dependents: [] },
  web: { shards: 4, dependents: [] },
  db: { shards: 1, dependents: [] },
  infra: { shards: 1, dependents: ['cli'] },
  cli: { shards: 2, dependents: [] },
};

/** What a source change in one platform package means for the apps and the other jobs. */
const PACKAGE_APP_IMPACT = {
  contract: ['api', 'api_db', 'worker', 'web', 'visual', 'cli'],
  'ai-providers': ['api'],
  api: ['api', 'api_db', 'worker'],
  web: ['web', 'visual'],
  db: ['api', 'api_db', 'worker'],
  infra: ['infra', 'cli', 'api'],
  cli: ['cli', 'worker'],
};

const ALL = Symbol('all');
const NONE = [];

const isTestPath = (p) => /(^|\/)(test|tests|__tests__|__fixtures__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
const isMarkdown = (p) => p.endsWith('.md');
const TELEMETRY = /(^|\/)telemetry(\/|[.-])|greptime/i;

/**
 * Map one changed file to the flags it selects. Returns an array of flags,
 * `pkg:<name>` / `pkgtest:<name>` markers, or ALL.
 */
export function classify(file) {
  const f = file.replace(/\\/g, '/');

  // --- Everything: the CI machinery itself and repo-wide build inputs. ---
  if (f.startsWith('scripts/ci/') || f.startsWith('.github/actions/')) return ALL;
  // images-workflow.spec (api) and changeset-config.test (cli) read workflows,
  // and ci.yml itself must prove it still works: every workflow change runs all.
  if (f.startsWith('.github/workflows/')) return ALL;
  if (['package.json', 'package-lock.json', 'tsconfig.base.json', '.nvmrc'].includes(f)) return ALL;

  // --- Repository metadata no job reads. ---
  if (f.startsWith('.github/')) return NONE; // issue templates, CODEOWNERS, dependabot
  if (['.gitattributes', '.prettierrc', '.dockerignore'].includes(f) || f.startsWith('.vscode/') || f.startsWith('spike/')) return NONE;
  if (f.startsWith('apps/android/') || f.startsWith('tests/e2e/')) return NONE; // android.yml / not run in CI

  // --- Documentation (any Markdown, and the files the assistant tripwire reads). ---
  if (f.startsWith('.claude/') || f.startsWith('.opencode/') || f === 'opencode.json') return ['docs'];
  if (isMarkdown(f)) {
    if (f.startsWith('.changeset/')) return ['changeset'];
    if (/^packages\/platform-[^/]+\//.test(f)) return ['docs', 'package_docs', 'package_checks'];
    if (f.startsWith('starter/')) return ['docs', 'starter'];
    return ['docs'];
  }

  // --- Root configuration read by specific checks. ---
  if (f === 'eslint.config.mjs' || f === '.eslintrc.js') return ['package_checks'];
  if (f === 'tsdoc.json' || f === 'typedoc.base.json') return ['package_docs'];
  if (f === '.spectral.yaml') return ['api'];
  if (f === '.gitignore' || f === 'LICENSE' || f === 'install.sh') return ['cli'];
  if (f.startsWith('.changeset/')) return ['changeset', 'cli'];

  // --- Platform packages. ---
  const pkg = /^packages\/platform-([^/]+)\/(.*)$/.exec(f);
  if (pkg) {
    const [, name, rest] = pkg;
    if (!PACKAGES[name]) return ALL;
    // A test-only change re-runs that package's tests, nothing downstream.
    if (isTestPath(rest)) {
      const flags = [`pkgtest:${name}`];
      if (name === 'api' && TELEMETRY.test(rest)) flags.push('greptime');
      return flags;
    }
    const flags = [`pkg:${name}`, ...PACKAGE_APP_IMPACT[name], 'package_checks', 'package_docs', 'changeset', 'consumer', 'starter'];
    if (name === 'api' && TELEMETRY.test(rest)) flags.push('greptime');
    if (name === 'infra' && rest.startsWith('telemetry/')) flags.push('infra');
    return flags;
  }
  if (f.startsWith('packages/shared/')) return ['api', 'web', 'visual', 'cli', 'infra', 'starter'];
  if (/^packages\/[^/]+\.json$/.test(f)) return ['package_checks', 'package_docs', 'starter'];

  // --- The reference apps. ---
  if (f.startsWith('apps/api/')) {
    const rest = f.slice('apps/api/'.length);
    const flags = ['api'];
    if (TELEMETRY.test(rest)) flags.push('greptime');
    if (rest.startsWith('test/')) {
      if (/\.db\.spec\.ts$/.test(rest) || rest.startsWith('test/helpers/') || rest.startsWith('test/integration/')) flags.push('api_db');
      return flags;
    }
    if (rest === 'scripts/worker-cycle-e2e.mjs') return ['worker'];
    return [...flags, 'api_db', 'worker'];
  }
  if (f.startsWith('apps/web/')) {
    if (isTestPath(f.slice('apps/web/'.length))) return ['web'];
    // The images spec (api) reads every app Dockerfile.
    if (f === 'apps/web/Dockerfile') return ['web', 'api'];
    return ['web', 'visual'];
  }
  if (f.startsWith('apps/cli/')) return f === 'apps/cli/Dockerfile' ? ['cli', 'api'] : ['cli'];
  if (f.startsWith('apps/stack-agent/')) return f === 'apps/stack-agent/Dockerfile' ? ['stack_agent', 'api'] : ['stack_agent'];

  // --- Generated infrastructure (api and cli tests read it too). ---
  if (f.startsWith('infra/compose/postgres-init/')) return ['infra', 'api_db', 'worker'];
  if (f === 'infra/compose/test.compose.yml') return ['infra', 'greptime', 'api'];
  if (f.startsWith('infra/')) return ['infra', 'api', 'cli'];

  // --- Test harnesses outside the apps. ---
  if (f.startsWith('tests/visual/')) return ['visual'];
  if (f.startsWith('tests/consumer-smoke/')) return ['consumer', 'package_checks'];

  // --- The starter and the scripts (their tests live in apps/cli). ---
  if (f.startsWith('starter/')) return ['starter', 'cli', 'package_checks'];
  if (f.startsWith('scripts/')) {
    const s = f.slice('scripts/'.length);
    if (s === 'check-single-instance.mjs') return ['single_instance', 'consumer'];
    if (s === 'check-package-docs.mjs') return ['package_docs', 'cli'];
    if (s === 'check-package-pack.mjs' || s === 'copy-license.mjs') return ['package_checks', 'consumer', 'starter'];
    if (/^(check-slice-peers|check-closed-lists|generate-slices-doc)\.mjs$/.test(s)) return ['package_checks', 'docs', 'cli'];
    if (/^(new-project|starter-smoke|starter-identity|sync-starter-versions|rename)\.mjs$/.test(s)) return ['starter', 'cli'];
    if (/^(platform-drift|dev-packages)\.mjs$/.test(s) || /\.ps1$/.test(s)) return ['cli'];
    return ALL;
  }

  return ALL;
}

/** Package test shards for the matrix: big packages sharded, the small ones in one entry. */
export function packageMatrix(names) {
  const entries = [];
  const small = [];
  for (const name of Object.keys(PACKAGES)) {
    if (!names.has(name)) continue;
    const { shards } = PACKAGES[name];
    if (shards === 1) {
      small.push(name);
      continue;
    }
    for (let i = 1; i <= shards; i += 1) {
      entries.push({ name: `${name} ${i}/${shards}`, ws: `-w @marinoscar/platform-${name}`, args: `--shard=${i}/${shards}` });
    }
  }
  if (small.length) {
    entries.push({ name: small.join(', '), ws: small.map((n) => `-w @marinoscar/platform-${n}`).join(' '), args: '' });
  }
  return entries;
}

/** Map a list of changed files to the job flags and the package matrix. */
export function detect(files, { all = false } = {}) {
  const flags = new Set();
  const pkgTests = new Set();
  const reasons = {};
  let everything = all;
  const note = (flag, file) => {
    (reasons[flag] ??= []).length < 3 && reasons[flag].push(file);
  };

  for (const file of files) {
    if (everything) break;
    const result = classify(file);
    if (result === ALL) {
      everything = true;
      reasons.all = [file];
      break;
    }
    for (const flag of result) {
      if (flag.startsWith('pkg:')) {
        const name = flag.slice(4);
        pkgTests.add(name);
        for (const dep of PACKAGES[name].dependents) pkgTests.add(dep);
        note('package_tests', file);
      } else if (flag.startsWith('pkgtest:')) {
        pkgTests.add(flag.slice(8));
        note('package_tests', file);
      } else {
        flags.add(flag);
        note(flag, file);
      }
    }
  }

  if (everything) {
    for (const flag of FLAGS) flags.add(flag);
    for (const name of Object.keys(PACKAGES)) pkgTests.add(name);
  }
  // The changed packages' typecheck and lint come with their tests.
  if (pkgTests.size) flags.add('package_checks');

  const out = Object.fromEntries(FLAGS.map((flag) => [flag, flags.has(flag)]));
  const matrix = packageMatrix(pkgTests);
  return {
    all: everything,
    flags: out,
    packages: [...pkgTests],
    matrix,
    reasons,
    // Any job that needs `npm ci` (everything but collector config / changeset-only).
    node: Object.entries(out).some(([k, v]) => v && k !== 'changeset') || matrix.length > 0,
  };
}

function parseArgs(argv) {
  const args = { all: false, base: '', head: 'HEAD', files: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--all') args.all = true;
    else if (a === '--base') args.base = argv[++i] ?? '';
    else if (a === '--head') args.head = argv[++i] ?? 'HEAD';
    else if (a === '--files') args.files = (argv[++i] ?? '').split(',').filter(Boolean);
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

function changedFiles(base, head) {
  const out = execFileSync('git', ['diff', '--name-only', '--no-renames', base, head], { encoding: 'utf8' });
  return out.split('\n').map((l) => l.trim()).filter(Boolean);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let files = args.files ?? [];
  let all = args.all;
  if (!all && !args.files) {
    if (!args.base) {
      all = true;
    } else {
      try {
        files = changedFiles(args.base, args.head);
      } catch (error) {
        // No usable history: run everything rather than guess.
        console.error(`git diff failed (${error.message.split('\n')[0]}); selecting every job.`);
        all = true;
      }
    }
  }

  const result = detect(files, { all });
  const lines = [
    ...FLAGS.map((flag) => `${flag}=${result.flags[flag]}`),
    `node=${result.node}`,
    `all=${result.all}`,
    `pkg_matrix=${JSON.stringify(result.matrix)}`,
    `pkg_workspaces=${result.packages.map((n) => `-w @marinoscar/platform-${n}`).join(' ')}`,
  ];

  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  else console.log(lines.join('\n'));

  const summary = [
    `### CI scope: ${result.all ? 'everything' : `${files.length} changed file(s)`}`,
    '',
    result.all && result.reasons.all ? `Everything runs because of \`${result.reasons.all[0]}\`.\n` : '',
    '| Job group | Runs | Because of (first files) |',
    '|---|---|---|',
    ...FLAGS.map((flag) => `| ${flag} | ${result.flags[flag] ? 'yes' : '—'} | ${(result.reasons[flag] ?? []).map((f) => `\`${f}\``).join(', ')} |`),
    `| package tests | ${result.packages.join(', ') || '—'} | ${(result.reasons.package_tests ?? []).map((f) => `\`${f}\``).join(', ')} |`,
    '',
  ].join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  else console.log(`\n${summary}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
