import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// The platform's vps.compose.yml builds `stack-agent` from apps/stack-agent,
// which exists only in the platform repository. This app runs the platform's
// published image instead, through an app overlay the VPS deploy applies
// last. The tag must be the platform version this app depends on (issue #1247).

const starterRoot = new URL('../../../', import.meta.url);
const overlay = new URL('infra/compose/app.vps.stack-agent-image.compose.yml', starterRoot);
const platformCliManifest = createRequire(import.meta.url).resolve('@marinoscar/platform-cli/package.json');

describe('the VPS stack-agent image overlay', () => {
  it('drops the build and pins the image to the installed platform version', () => {
    const { version } = JSON.parse(readFileSync(platformCliManifest, 'utf8')) as { version: string };
    const text = readFileSync(overlay, 'utf8');
    expect(text).toMatch(/^\s*build: !reset null\s*$/m);
    const tag = /^\s*image:\s*\S*-stack-agent:(\S+)\s*$/m.exec(text)?.[1];
    expect(tag).toBe(version);
  });

  it('does not ship apps/stack-agent, so the generated build cannot work', () => {
    expect(existsSync(new URL('apps/stack-agent', starterRoot))).toBe(false);
  });
});
