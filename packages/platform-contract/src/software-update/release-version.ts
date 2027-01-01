// The rules for a release version, in one place: the CLI, the API and the web
// form all judge a proposed version with these functions, so a number one of
// them accepts is never refused later by another (#1260). Zod-free.

const RELEASE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * The size of an automatic version bump. Never `major`: only a person raises that.
 *
 * @stability stable
 */
export type ReleaseBump = 'minor' | 'patch';

function parts(value: string): [number, number, number] | undefined {
  const match = RELEASE_VERSION.exec(value.trim());
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Whether `value` is MAJOR.MINOR.PATCH with nothing after it. The deploy
 * refuses suffixes such as `-rc.1`, so every caller does.
 *
 * @stability stable
 */
export function isReleaseVersion(value: string): boolean {
  return parts(value) !== undefined;
}

/**
 * Negative when `a` is older than `b`, zero when equal. An unparseable value
 * sorts below every version.
 *
 * @stability stable
 */
export function compareReleaseVersions(a: string, b: string): number {
  const left = parts(a) ?? [-1, 0, 0];
  const right = parts(b) ?? [-1, 0, 0];
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * The highest of the versions given: what a new one must be above. Values that
 * are missing or not a version are ignored.
 *
 * @stability stable
 */
export function releaseVersionFloor(...versions: readonly (string | undefined)[]): string | undefined {
  return versions
    .filter((version): version is string => version !== undefined && isReleaseVersion(version))
    .reduce<string | undefined>(
      (highest, version) =>
        highest === undefined || compareReleaseVersions(version, highest) > 0 ? version.trim() : highest,
      undefined,
    );
}

/**
 * The next version above `floor`. Raises the minor or the patch number, never
 * the major.
 *
 * @stability stable
 */
export function nextReleaseVersion(floor: string, bump: ReleaseBump = 'patch'): string {
  const [major, minor, patch] = parts(floor) ?? [1, 0, 0];
  return bump === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/**
 * The automatic bump for a set of commit subjects: `minor` when one of them is
 * a Conventional Commits `feat`, else `patch`. A breaking change (`!`) does not
 * raise the major number; a person does that.
 *
 * @stability stable
 */
export function releaseBumpFor(commitSubjects: readonly string[]): ReleaseBump {
  return commitSubjects.some((subject) => /^feat(\([^)]*\))?!?:/i.test(subject.trim())) ? 'minor' : 'patch';
}

/**
 * Why `proposed` cannot be released above `floor`, in words a person can act
 * on, or `undefined` when it can.
 *
 * @stability stable
 */
export function releaseVersionProblem(
  proposed: string,
  floor: string | undefined,
  suggested?: string,
): string | undefined {
  if (!isReleaseVersion(proposed)) return `${proposed} is not a version. Use three numbers, such as 1.4.0.`;
  if (floor === undefined || compareReleaseVersions(proposed, floor) > 0) return undefined;
  const use = suggested ?? nextReleaseVersion(floor);
  return compareReleaseVersions(proposed, floor) === 0
    ? `${proposed} is already taken. Use ${use} or another version above ${floor}.`
    : `${proposed} is older than ${floor}. Use ${use} or another version above ${floor}.`;
}
