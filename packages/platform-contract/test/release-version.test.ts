import { describe, expect, it } from 'vitest';

import {
  compareReleaseVersions,
  isReleaseVersion,
  nextReleaseVersion,
  releaseBumpFor,
  releaseVersionFloor,
  releaseVersionProblem,
} from '../src/software-update/index.js';

const UNPARSEABLE = ['', '1.4', '1.4.0.1', 'v1.4.0', '1.4.0-rc.1', '1.4.0+7', '1.x.0', 'latest'];

describe('isReleaseVersion', () => {
  it('accepts three numbers, surrounding whitespace included', () => {
    for (const good of ['0.0.0', '1.4.0', '10.20.30', ' 1.4.0\n']) expect(isReleaseVersion(good), good).toBe(true);
  });

  it('refuses everything else, suffixes included', () => {
    for (const bad of UNPARSEABLE) expect(isReleaseVersion(bad), bad).toBe(false);
  });
});

describe('compareReleaseVersions', () => {
  it('compares numerically, not as text', () => {
    expect(compareReleaseVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.9.0', '1.10.0')).toBeLessThan(0);
    expect(compareReleaseVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareReleaseVersions('10.0.0', '9.99.99')).toBeGreaterThan(0);
  });

  it('is zero for equal versions', () => {
    expect(compareReleaseVersions('1.4.0', ' 1.4.0 ')).toBe(0);
  });

  it('sorts an unparseable value below every version', () => {
    for (const bad of UNPARSEABLE) {
      expect(compareReleaseVersions(bad, '0.0.0'), bad).toBeLessThan(0);
      expect(compareReleaseVersions('0.0.0', bad), bad).toBeGreaterThan(0);
    }
    expect(compareReleaseVersions('x', 'y')).toBe(0);
  });
});

describe('releaseVersionFloor', () => {
  it('is the highest of those given, in either order', () => {
    expect(releaseVersionFloor('1.9.0', '1.10.0')).toBe('1.10.0');
    expect(releaseVersionFloor('1.10.0', '1.9.0')).toBe('1.10.0');
  });

  it('ignores what is missing or not a version', () => {
    expect(releaseVersionFloor(undefined, 'junk', '1.2.3', '9.9.9-rc.1')).toBe('1.2.3');
  });

  it('is undefined when nothing is usable', () => {
    expect(releaseVersionFloor()).toBeUndefined();
    expect(releaseVersionFloor(undefined, 'junk')).toBeUndefined();
  });

  it('returns the value without surrounding whitespace', () => {
    expect(releaseVersionFloor(' 1.2.3\n')).toBe('1.2.3');
    expect(releaseVersionFloor('1.0.0', ' 1.2.3 ')).toBe('1.2.3');
  });
});

describe('nextReleaseVersion', () => {
  it('raises the patch by default', () => {
    expect(nextReleaseVersion('1.4.9')).toBe('1.4.10');
  });

  it('raises the minor and resets the patch', () => {
    expect(nextReleaseVersion('1.9.7', 'minor')).toBe('1.10.0');
  });

  it('starts from 1.0.0 when the floor cannot be parsed', () => {
    expect(nextReleaseVersion('junk')).toBe('1.0.1');
    expect(nextReleaseVersion('junk', 'minor')).toBe('1.1.0');
  });
});

describe('releaseBumpFor', () => {
  it('is minor when one subject is a feat', () => {
    for (const subject of ['feat: a', 'feat(web): a', 'FEAT(api): a', '  feat: padded']) {
      expect(releaseBumpFor(['fix: x', subject]), subject).toBe('minor');
    }
  });

  it('is minor, never major, for a breaking feat', () => {
    for (const subject of ['feat!: drop v1', 'feat(api)!: drop v1']) {
      expect(releaseBumpFor([subject]), subject).toBe('minor');
      expect(nextReleaseVersion('1.4.2', releaseBumpFor([subject]))).toBe('1.5.0');
    }
  });

  it('is patch for everything else, and for no commits at all', () => {
    expect(releaseBumpFor([])).toBe('patch');
    expect(
      releaseBumpFor(['fix: a', 'fix!: b', 'feature: c', 'feats: d', 'docs: mention feat: e', 'Merge branch feat/x']),
    ).toBe('patch');
  });
});

describe('releaseVersionProblem', () => {
  it('has none above the floor, or with no floor', () => {
    expect(releaseVersionProblem('1.10.0', '1.9.0')).toBeUndefined();
    expect(releaseVersionProblem('2.0.0', '1.9.0')).toBeUndefined();
    expect(releaseVersionProblem('0.0.1', undefined)).toBeUndefined();
  });

  it('says a version is taken, naming what to use', () => {
    expect(releaseVersionProblem('1.5.1', '1.5.1', '1.5.2')).toBe(
      '1.5.1 is already taken. Use 1.5.2 or another version above 1.5.1.',
    );
  });

  it('says a version is older, suggesting the next patch when none is given', () => {
    expect(releaseVersionProblem('1.9.0', '1.10.0')).toBe(
      '1.9.0 is older than 1.10.0. Use 1.10.1 or another version above 1.10.0.',
    );
  });

  it('says what is not a version, whatever the floor', () => {
    for (const floor of [undefined, '1.0.0']) {
      expect(releaseVersionProblem('1.4', floor)).toBe('1.4 is not a version. Use three numbers, such as 1.4.0.');
    }
  });
});
