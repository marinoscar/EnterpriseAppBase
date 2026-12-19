// =============================================================================
// The composed nginx configuration, run by a real nginx
// =============================================================================
//
// Two configurations, each exactly as base.compose.yml mounts it into the
// container (nginx.conf, csp.conf, platform/, app.d/):
//
//   - the reference app's infra/nginx, as installed by `platform-infra sync`;
//   - the same with EvoPath's overlay fixtures in app.d/ (two SSE locations
//     through platform/sse-proxy.conf, geolocation=(self)), proving those
//     differences need no platform file edit.
//
// Each is checked with `nginx -t`, then served against a stub API to prove
// what a browser receives: every response, the app's SSE routes included,
// carries the security headers. The container paths (/etc/nginx, the
// upstream host names, the ports) are rewritten into a scratch directory so a
// local nginx can run it unprivileged. Without an nginx binary the suite is
// skipped with a message; GitHub's Ubuntu runners have one, and CI also runs
// `nginx -t` in the pinned image (ci.yml).
// =============================================================================

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPO_ROOT = join(PACKAGE_ROOT, '..', '..');
const REFERENCE = join(REPO_ROOT, 'infra', 'nginx');
const EVOPATH_APP_D = join(PACKAGE_ROOT, 'test', 'fixtures', 'overlays', 'evopath', 'nginx', 'app.d');

const CSP_APP_D = join(PACKAGE_ROOT, 'test', 'fixtures', 'overlays', 'csp', 'nginx', 'app.d');

const HAS_NGINX = spawnSync('nginx', ['-v'], { encoding: 'utf8' }).status === 0;
if (!HAS_NGINX) {
  console.warn('[platform-infra] no `nginx` binary: the nginx -t and header tests are SKIPPED here. CI runs them.');
}

/** The security headers platform/security-headers.conf sets, read from the file itself. */
function securityHeaderNames(): string[] {
  const text = readFileSync(join(REFERENCE, 'platform', 'security-headers.conf'), 'utf8');
  return [...text.matchAll(/^add_header\s+([\w-]+)/gm)].map((m) => m[1]!.toLowerCase());
}

/** Copies a directory, rewriting every text file with `rewrite`. */
function copyRewritten(from: string, to: string, rewrite: (text: string) => string): void {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const source = join(from, name);
    const target = join(to, name);
    if (statSync(source).isDirectory()) copyRewritten(source, target, rewrite);
    else writeFileSync(target, rewrite(readFileSync(source, 'utf8')));
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolvePort(typeof address === 'object' && address !== null ? address.port : 0));
    });
  });
}

interface Stack {
  dir: string;
  port: number;
  nginx?: ChildProcess;
  api?: Server;
}

/**
 * Lays out /etc/nginx as base.compose.yml mounts it, in a scratch directory,
 * with `appD` as app.d/ (default: the reference app's).
 */
async function layout(appD = join(REFERENCE, 'app.d')): Promise<Stack & { apiPort: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'platform-infra-nginx-'));
  const [port, statusPort, apiPort] = [await freePort(), await freePort(), await freePort()];
  const rewrite = (text: string): string =>
    text
      .replaceAll('/etc/nginx/', `${dir}/etc/`)
      .replace(/^(\s*)listen 80;/m, `$1listen 127.0.0.1:${port};`)
      .replace(/^(\s*)listen 8081;/m, `$1listen 127.0.0.1:${statusPort};`)
      .replace(/server api:3000;/, `server 127.0.0.1:${apiPort};`)
      .replace(/server web:5173;/, `server 127.0.0.1:${apiPort};`)
      .replace(/^pid .*;$/m, `pid ${dir}/nginx.pid;`)
      .replace(/^error_log \S+/m, `error_log ${dir}/error.log`)
      .replace(/access_log \/var\/log\/nginx\/access\.log main;/, `access_log ${dir}/access.log main;`)
      .replace(
        /^http \{$/m,
        `http {\n    client_body_temp_path ${dir}/tmp/body;\n    proxy_temp_path ${dir}/tmp/proxy;\n` +
          `    fastcgi_temp_path ${dir}/tmp/fastcgi;\n    uwsgi_temp_path ${dir}/tmp/uwsgi;\n    scgi_temp_path ${dir}/tmp/scgi;`,
      );
  const etc = join(dir, 'etc');
  mkdirSync(join(dir, 'tmp'), { recursive: true });
  mkdirSync(etc, { recursive: true });
  for (const file of ['nginx.conf', 'csp.conf']) writeFileSync(join(etc, file), rewrite(readFileSync(join(REFERENCE, file), 'utf8')));
  copyRewritten(join(REFERENCE, 'platform'), join(etc, 'platform'), rewrite);
  copyRewritten(join(REFERENCE, 'app.d'), join(etc, 'app.d'), rewrite);
  if (appD !== join(REFERENCE, 'app.d')) copyRewritten(appD, join(etc, 'app.d'), rewrite);
  if (existsSync('/etc/nginx/mime.types')) cpSync('/etc/nginx/mime.types', join(etc, 'mime.types'));
  else writeFileSync(join(etc, 'mime.types'), 'types { text/html html; }\n');
  return { dir, port, apiPort };
}

function nginxTest(dir: string): { status: number | null; output: string } {
  const result = spawnSync('nginx', ['-t', '-p', dir, '-e', join(dir, 'error.log'), '-c', join(dir, 'etc', 'nginx.conf')], {
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/** Starts the stub API and nginx; resolves once nginx answers. */
async function start(stack: Stack & { apiPort: number }): Promise<void> {
  stack.api = createServer((request, response) => {
    const sse = request.url?.endsWith('/stream') === true;
    // `x-stub-url`: the path the API received, so a test can prove what nginx rewrote it to.
    response.writeHead(200, { 'Content-Type': sse ? 'text/event-stream' : 'application/json', 'x-stub-url': request.url ?? '' });
    response.end(sse ? 'data: {"ok":true}\n\n' : '{"ok":true}');
  });
  await new Promise<void>((resolveListen) => stack.api!.listen(stack.apiPort, '127.0.0.1', resolveListen));
  stack.nginx = spawn(
    'nginx',
    ['-p', stack.dir, '-e', join(stack.dir, 'error.log'), '-c', join(stack.dir, 'etc', 'nginx.conf'), '-g', 'daemon off; master_process off;'],
    { stdio: 'ignore' },
  );
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await fetch(`http://127.0.0.1:${stack.port}/nginx-health`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error(`nginx did not start: ${readFileSync(join(stack.dir, 'error.log'), 'utf8')}`);
}

async function stop(stack: Stack | undefined): Promise<void> {
  if (stack === undefined) return;
  stack.nginx?.kill('SIGTERM');
  await new Promise<void>((r) => (stack.api ? stack.api.close(() => r()) : r()));
  rmSync(stack.dir, { recursive: true, force: true });
}

describe.skipIf(!HAS_NGINX)('the reference app nginx configuration', () => {
  let stack: (Stack & { apiPort: number }) | undefined;
  beforeAll(async () => {
    stack = await layout();
    await start(stack);
  });
  afterAll(() => stop(stack));

  it('passes nginx -t with the empty app.d include points', () => {
    const result = nginxTest(stack!.dir);
    expect(result.output).toMatch(/syntax is ok/);
    expect(result.status).toBe(0);
  });

  it.each(['/', '/api/health', '/api/notifications/stream', '/api/ai/responses/stream', '/nginx-health'])(
    '%s carries every security header, the Permissions-Policy from app.d/',
    async (path) => {
      const response = await fetch(`http://127.0.0.1:${stack!.port}${path}`);
      for (const name of [...securityHeaderNames(), 'permissions-policy']) {
        expect(response.headers.get(name), `${path}: ${name}`).not.toBeNull();
      }
      expect(response.headers.get('permissions-policy')).toBe('camera=(), microphone=(self), geolocation=(), payment=()');
    },
  );
});

// The OAuth server's well-known documents (PP-15.6): published at the site root from platform/oauth-server.conf,
// which the reference app opts into in app.d/locations/oauth-server.conf. JSON, never the SPA (the stub API answers
// `location /` too, as the web upstream, with the same JSON, so what proves "not the SPA" is the x-stub-url header:
// an openid-configuration 404 is answered by nginx and never reaches any upstream).
describe.skipIf(!HAS_NGINX)('the OAuth well-known locations (PP-15.6)', () => {
  let stack: (Stack & { apiPort: number }) | undefined;
  beforeAll(async () => {
    stack = await layout();
    await start(stack);
  });
  afterAll(() => stop(stack));

  const get = (path: string) => fetch(`http://127.0.0.1:${stack!.port}${path}`);

  it.each([
    ['/.well-known/oauth-authorization-server', '/api/oauth/.well-known/authorization-server'],
    ['/.well-known/oauth-authorization-server/', '/api/oauth/.well-known/authorization-server'],
    ['/.well-known/oauth-authorization-server/api/mcp', '/api/oauth/.well-known/authorization-server'],
    ['/.well-known/oauth-protected-resource', '/api/oauth/.well-known/protected-resource'],
    ['/.well-known/oauth-protected-resource/api/mcp', '/api/oauth/.well-known/protected-resource/api/mcp'],
  ])('%s is proxied to the API as %s', async (path, apiPath) => {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-stub-url')).toBe(apiPath);
    expect(response.headers.get('content-type')).toContain('application/json');
  });

  it('keeps the query string and the server-level security headers (nosniff included) on a proxied document', async () => {
    const response = await get('/.well-known/oauth-protected-resource/api/mcp?x=1');
    expect(response.headers.get('x-stub-url')).toBe('/api/oauth/.well-known/protected-resource/api/mcp?x=1');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    for (const name of [...securityHeaderNames(), 'permissions-policy']) expect(response.headers.get(name), name).not.toBeNull();
  });

  it.each(['/.well-known/openid-configuration', '/.well-known/openid-configuration/api/mcp', '/.well-known/oauth-nothing-here'])(
    '%s is a JSON 404 answered by nginx, with every security header, never the SPA',
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(response.headers.get('x-stub-url')).toBeNull();
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      for (const name of [...securityHeaderNames(), 'permissions-policy']) expect(response.headers.get(name), name).not.toBeNull();
      expect(JSON.parse(await response.text()).error).toBe('not_found');
    },
  );

  it('does not capture neighbours: assetlinks and a lookalike still follow their own rules', async () => {
    expect((await get('/.well-known/assetlinks.json')).headers.get('x-stub-url')).toBe('/api/well-known/assetlinks.json');
    // a lookalike that is not in the oauth- family falls through to the web upstream like any other path
    expect((await get('/.well-known/other')).headers.get('x-stub-url')).toBe('/.well-known/other');
  });
});

// The OAuth consent and error pages are SPA routes that must never be framed: DENY and frame-ancestors 'none',
// with every other CSP directive (and every other header) unchanged.
describe.skipIf(!HAS_NGINX)('the never-framed OAuth pages', () => {
  let stack: (Stack & { apiPort: number }) | undefined;
  beforeAll(async () => {
    stack = await layout(CSP_APP_D);
    await start(stack);
  });
  afterAll(() => stop(stack));

  const get = (path: string) => fetch(`http://127.0.0.1:${stack!.port}${path}`);

  it.each(['/oauth/consent', '/oauth/consent?request=abc', '/oauth/consent/', '/oauth/error', '/oauth/error?code=access_denied'])(
    '%s is served by the SPA location with X-Frame-Options DENY and frame-ancestors none',
    async (path) => {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-frame-options')).toBe('DENY');
      const policy = response.headers.get('content-security-policy') ?? '';
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toContain("frame-ancestors 'self'");
      // the rest of the policy, the app's additions included, is kept
      expect(policy).toContain("script-src 'self';");
      expect(policy).toContain("connect-src 'self' https: wss://realtime.example.com;");
      expect(policy.endsWith("frame-ancestors 'none'; frame-src https://www.youtube.com")).toBe(true);
      for (const name of [...securityHeaderNames(), 'permissions-policy']) expect(response.headers.get(name), name).not.toBeNull();
    },
  );

  it.each(['/', '/oauth', '/oauth/consent-x', '/oauth/consentx/y', '/settings/oauth/consent', '/api/health', '/api/docs'])(
    '%s keeps SAMEORIGIN and frame-ancestors self',
    async (path) => {
      const response = await get(path);
      expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(response.headers.get('content-security-policy') ?? '').toContain("frame-ancestors 'self'");
    },
  );
});

describe.skipIf(!HAS_NGINX)('EvoPath overlays in app.d/, with no platform file edited', () => {
  let stack: (Stack & { apiPort: number }) | undefined;
  beforeAll(async () => {
    stack = await layout(EVOPATH_APP_D);
    await start(stack);
  });
  afterAll(() => stop(stack));

  it('passes nginx -t', () => {
    const result = nginxTest(stack!.dir);
    expect(result.output).toMatch(/syntax is ok/);
    expect(result.status).toBe(0);
  });

  it.each(['/api/coach/chat/stream', '/api/ai/training/stream'])('%s streams through the snippet with every security header', async (path) => {
    const response = await fetch(`http://127.0.0.1:${stack!.port}${path}`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toBe('data: {"ok":true}\n\n');
    for (const name of [...securityHeaderNames(), 'permissions-policy']) {
      expect(response.headers.get(name), `${path}: ${name}`).not.toBeNull();
    }
  });

  it('keeps the security headers in a location that adds a header of its own', async () => {
    const response = await fetch(`http://127.0.0.1:${stack!.port}/api/ai/training/stream`, { method: 'POST', body: '{}' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(response.headers.get('strict-transport-security')).toContain('max-age=');
  });

  it('serves the app’s Permissions-Policy everywhere', async () => {
    for (const path of ['/', '/api/coach/chat/stream']) {
      const response = await fetch(`http://127.0.0.1:${stack!.port}${path}`);
      expect(response.headers.get('permissions-policy'), path).toBe('camera=(), microphone=(self), geolocation=(self), payment=()');
    }
  });
});

// The app.d/csp/ include point (PP-14.22): sources added to the default policy
// by files in the app's own directory, no copy of the policy.
describe.skipIf(!HAS_NGINX)('the app.d/csp include point', () => {
  const policyOf = async (stack: Stack, path: string): Promise<string> => {
    const response = await fetch(`http://127.0.0.1:${stack.port}${path}`);
    return response.headers.get('content-security-policy') ?? '';
  };

  it('serves the platform policy untouched when app.d/csp/ is empty', async () => {
    const stack = await layout();
    try {
      await start(stack);
      expect(nginxTest(stack.dir).output).toMatch(/syntax is ok/);
      const policy = await policyOf(stack, '/');
      expect(policy).toContain("connect-src 'self' https:; worker-src 'self'");
      expect(policy.endsWith("frame-ancestors 'self'")).toBe(true);
    } finally {
      await stop(stack);
    }
  });

  it('appends an app source to connect-src and a new directive, and leaves /api/docs alone', async () => {
    const stack = await layout(CSP_APP_D);
    try {
      await start(stack);
      const test = nginxTest(stack.dir);
      expect(test.output).toMatch(/syntax is ok/);
      expect(test.status).toBe(0);
      const policy = await policyOf(stack, '/');
      expect(policy).toContain("connect-src 'self' https: wss://realtime.example.com; worker-src 'self'");
      expect(policy.endsWith("frame-ancestors 'self'; frame-src https://www.youtube.com")).toBe(true);
      expect(policy).toContain("script-src 'self';");
      const docs = await policyOf(stack, '/api/docs');
      expect(docs).not.toContain('realtime.example.com');
      expect(docs).not.toContain('youtube');
    } finally {
      await stop(stack);
    }
  });

  // The WebAssembly opt-in (seam request #1252): only exactly `1` adds
  // 'wasm-unsafe-eval' to script-src; no app file can put another value there.
  const wasmAppD = (body: string | undefined): string => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-infra-wasm-'));
    mkdirSync(join(dir, 'csp'), { recursive: true });
    if (body !== undefined) writeFileSync(join(dir, 'csp', 'wasm-unsafe-eval.conf'), body);
    return dir;
  };
  const scriptSrc = (policy: string): string => /script-src [^;]*/.exec(policy)?.[0] ?? '';

  it.each([
    ['no file', undefined, "script-src 'self'"],
    ['default 1', 'default 1;\n', "script-src 'self' 'wasm-unsafe-eval'"],
    ['a hostile value', `default "1 'unsafe-inline' https://evil.example";\n`, "script-src 'self'"],
    ['the value 0', 'default 0;\n', "script-src 'self'"],
    ['the value 11', 'default 11;\n', "script-src 'self'"],
  ])('script-src with %s', async (_name, body, expected) => {
    const appD = wasmAppD(body);
    const stack = await layout(appD);
    try {
      await start(stack);
      expect(nginxTest(stack.dir).output).toMatch(/syntax is ok/);
      const policy = await policyOf(stack, '/');
      expect(scriptSrc(policy)).toBe(expected);
      expect(policy).not.toContain('evil.example');
      expect(policy).toContain("style-src 'self' 'unsafe-inline';");
      const docs = await policyOf(stack, '/api/docs');
      expect(docs).not.toContain('wasm');
      expect(scriptSrc(docs)).toBe("script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net");
    } finally {
      await stop(stack);
      rmSync(appD, { recursive: true, force: true });
    }
  });
});
