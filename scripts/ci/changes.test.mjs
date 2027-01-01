// Tests for scripts/ci/changes.mjs, CI's change detector.
// Run: node --test scripts/ci/changes.test.mjs (stock Node 20+, no install).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, detect, packageMatrix, FLAGS, PACKAGES } from './changes.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'changes.mjs');

/** The flags set to true for a change, sorted. */
const on = (files) => FLAGS.filter((f) => detect(files).flags[f]).sort();
const names = (matrix) => matrix.map((m) => m.name);

describe('detect with all: true', () => {
  const r = detect([], { all: true });

  it('selects every flag', () => {
    assert.equal(r.all, true);
    for (const flag of FLAGS) assert.equal(r.flags[flag], true, flag);
    assert.equal(r.node, true);
  });

  it('selects every package', () => {
    assert.deepEqual([...r.packages].sort(), Object.keys(PACKAGES).sort());
  });

  it('builds 4 + 4 + 2 shards plus one combined small-package entry', () => {
    assert.equal(r.matrix.length, 11);
    assert.equal(r.matrix.filter((m) => m.name.startsWith('api ')).length, 4);
    assert.equal(r.matrix.filter((m) => m.name.startsWith('web ')).length, 4);
    assert.equal(r.matrix.filter((m) => m.name.startsWith('cli ')).length, 2);
    const small = r.matrix.at(-1);
    assert.equal(small.name, 'contract, ai-providers, db, infra');
  });
});

describe('the safety rule: unknown paths select everything', () => {
  for (const file of ['newdir/x.txt', 'scripts/unknown.mjs', 'packages/platform-nope/src/a.ts']) {
    it(`${file}`, () => {
      const r = detect([file]);
      assert.equal(r.all, true);
      for (const flag of FLAGS) assert.equal(r.flags[flag], true, flag);
      assert.equal(r.matrix.length, 11);
    });
  }
});

describe('files that trigger everything', () => {
  for (const file of [
    'package-lock.json',
    'package.json',
    '.github/workflows/ci.yml',
    '.github/workflows/release.yml',
    '.github/actions/setup/action.yml',
    'scripts/ci/changes.mjs',
  ]) {
    it(`${file}`, () => {
      const r = detect([file]);
      assert.equal(r.all, true);
      assert.equal(r.reasons.all[0], file);
    });
  }
});

describe('documentation-only changes', () => {
  for (const file of ['docs/TESTING.md', 'AGENTS.md', 'apps/api/AGENTS.md', '.claude/agents/backend-dev.md']) {
    it(`${file} selects only docs`, () => {
      const r = detect([file]);
      assert.equal(r.all, false);
      assert.deepEqual(on([file]), ['docs']);
      assert.deepEqual(r.matrix, []);
      assert.deepEqual(r.packages, []);
    });
  }

  it('a package README selects docs, package_docs and package_checks but no package tests', () => {
    const files = ['packages/platform-api/README.md'];
    const r = detect(files);
    assert.deepEqual(on(files), ['docs', 'package_checks', 'package_docs']);
    assert.deepEqual(r.matrix, []);
    assert.deepEqual(r.packages, []);
    assert.equal(r.flags.api, false);
    assert.equal(r.flags.web, false);
  });
});

describe('no-op changes', () => {
  for (const file of ['.github/ISSUE_TEMPLATE/bug_report.yml', 'apps/android/x.kt', 'tests/e2e/specs/a.spec.ts']) {
    it(`${file} selects nothing`, () => {
      const r = detect([file]);
      assert.equal(r.all, false);
      assert.deepEqual(on([file]), []);
      assert.deepEqual(r.matrix, []);
      assert.equal(r.node, false);
    });
  }
});

describe('app changes', () => {
  it('web source selects web and visual, not api', () => {
    const files = ['apps/web/src/pages/Foo.tsx'];
    assert.deepEqual(on(files), ['visual', 'web']);
    assert.equal(detect(files).flags.api, false);
  });

  it('a web test selects web but not visual', () => {
    const files = ['apps/web/src/__tests__/a.test.tsx'];
    assert.deepEqual(on(files), ['web']);
  });

  it('api source selects api, api_db and worker', () => {
    assert.deepEqual(on(['apps/api/src/x.ts']), ['api', 'api_db', 'worker']);
  });

  it('an api unit/integration spec selects api only', () => {
    assert.deepEqual(on(['apps/api/test/foo.spec.ts']), ['api']);
  });

  it('an api *.db.spec.ts selects api and api_db', () => {
    assert.deepEqual(on(['apps/api/test/foo.db.spec.ts']), ['api', 'api_db']);
  });

  it('telemetry paths under apps/api select greptime', () => {
    assert.equal(detect(['apps/api/src/telemetry/x.ts']).flags.greptime, true);
    assert.equal(detect(['apps/api/test/telemetry/x.spec.ts']).flags.greptime, true);
    assert.equal(detect(['apps/api/src/x.ts']).flags.greptime, false);
  });
});

describe('platform package changes', () => {
  it('a contract source change propagates to its dependents', () => {
    const files = ['packages/platform-contract/src/a.ts'];
    const r = detect(files);
    assert.deepEqual([...r.packages].sort(), ['api', 'cli', 'contract', 'web']);
    for (const flag of ['api', 'web', 'cli', 'consumer', 'starter', 'changeset', 'package_checks']) {
      assert.equal(r.flags[flag], true, flag);
    }
    const n = names(r.matrix);
    for (const shard of ['api 1/4', 'api 4/4', 'web 1/4', 'web 4/4', 'cli 1/2', 'cli 2/2', 'contract']) {
      assert.ok(n.includes(shard), `${shard} in ${n.join('|')}`);
    }
  });

  it('a platform-web source change tests web only among packages', () => {
    const files = ['packages/platform-web/src/a.ts'];
    const r = detect(files);
    assert.deepEqual(r.packages, ['web']);
    assert.equal(r.matrix.length, 4);
    assert.equal(r.flags.web, true);
    assert.equal(r.flags.visual, true);
    assert.equal(r.flags.api, false);
  });

  it('a package test-only change runs that package shards and package_checks only', () => {
    const files = ['packages/platform-api/test/a.spec.ts'];
    const r = detect(files);
    assert.deepEqual(r.packages, ['api']);
    assert.equal(r.matrix.length, 4);
    assert.equal(r.flags.package_checks, true);
    for (const flag of ['consumer', 'starter', 'changeset', 'api']) assert.equal(r.flags[flag], false, flag);
  });

  it('src/testing/ is published source, not a test path', () => {
    const files = ['packages/platform-api/src/testing/conformance.ts'];
    const r = detect(files);
    assert.equal(r.flags.api, true);
    assert.equal(r.flags.consumer, true);
    assert.ok(r.packages.includes('api'));
  });

  it('classify marks a test file with pkgtest and a source file with pkg', () => {
    assert.deepEqual(classify('packages/platform-db/test/a.spec.ts'), ['pkgtest:db']);
    assert.ok(classify('packages/platform-db/src/a.ts').includes('pkg:db'));
  });
});

describe('changesets', () => {
  it('a changeset file selects only changeset', () => {
    const files = ['.changeset/foo.md'];
    assert.deepEqual(on(files), ['changeset']);
    assert.equal(detect(files).node, false);
  });
});

describe('package matrix shape', () => {
  it('every entry has name, ws and args; shards use --shard=i/n', () => {
    const matrix = packageMatrix(new Set(['api', 'cli']));
    assert.deepEqual(matrix.map((m) => m.args), ['--shard=1/4', '--shard=2/4', '--shard=3/4', '--shard=4/4', '--shard=1/2', '--shard=2/2']);
    for (const m of matrix) {
      assert.equal(typeof m.name, 'string');
      assert.match(m.ws, /^-w @marinoscar\/platform-(api|cli)$/);
    }
    assert.equal(matrix[1].name, 'api 2/4');
  });

  it('small packages are combined into one entry with several -w flags', () => {
    const matrix = packageMatrix(new Set(['contract', 'db', 'infra']));
    assert.equal(matrix.length, 1);
    assert.equal(matrix[0].name, 'contract, db, infra');
    assert.equal(matrix[0].args, '');
    assert.equal(matrix[0].ws, '-w @marinoscar/platform-contract -w @marinoscar/platform-db -w @marinoscar/platform-infra');
  });

  it('is empty for no packages', () => {
    assert.deepEqual(packageMatrix(new Set()), []);
  });
});

describe('command line', () => {
  const baseEnv = { ...process.env };
  delete baseEnv.GITHUB_OUTPUT;
  delete baseEnv.GITHUB_STEP_SUMMARY;

  it('prints the result when GITHUB_OUTPUT is unset', () => {
    const out = execFileSync('node', [SCRIPT, '--files', 'docs/README.md'], { env: baseEnv, encoding: 'utf8' });
    assert.match(out, /^docs=true$/m);
    assert.match(out, /^api=false$/m);
    assert.match(out, /^pkg_matrix=\[\]$/m);
  });

  it('writes key=value lines to GITHUB_OUTPUT', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-changes-'));
    try {
      const output = join(dir, 'output');
      const summary = join(dir, 'summary');
      writeFileSync(output, '');
      execFileSync('node', [SCRIPT, '--files', 'docs/README.md'], {
        env: { ...baseEnv, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
        encoding: 'utf8',
      });
      const text = readFileSync(output, 'utf8');
      assert.match(text, /^docs=true$/m);
      assert.match(text, /^api=false$/m);
      assert.match(text, /^node=true$/m);
      assert.match(text, /^all=false$/m);
      assert.match(text, /^pkg_matrix=\[\]$/m);
      assert.match(readFileSync(summary, 'utf8'), /CI scope/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--all selects everything', () => {
    const out = execFileSync('node', [SCRIPT, '--all'], { env: baseEnv, encoding: 'utf8' });
    assert.match(out, /^api=true$/m);
    assert.match(out, /^all=true$/m);
  });
});
