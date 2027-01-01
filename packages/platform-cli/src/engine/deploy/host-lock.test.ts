import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { acquireHostLock, HOST_LOCK_FILE } from './host-lock.js';

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'hostlock-'));
}

describe('acquireHostLock', () => {
  it('writes the holder and removes the file on release', async () => {
    const proxyRoot = dir();
    const release = await acquireHostLock({ proxyRoot, command: 'update', app: 'shop', pid: 111 });
    const held = JSON.parse(readFileSync(join(proxyRoot, HOST_LOCK_FILE), 'utf8'));
    expect(held).toMatchObject({ pid: 111, app: 'shop', command: 'update' });
    expect(typeof held.startedAt).toBe('string');
    release();
    expect(existsSync(join(proxyRoot, HOST_LOCK_FILE))).toBe(false);
  });

  it('waits for a live holder, reports progress, then proceeds', async () => {
    const proxyRoot = dir();
    const path = join(proxyRoot, HOST_LOCK_FILE);
    writeFileSync(path, JSON.stringify({ pid: 5, app: 'other', command: 'install', startedAt: 'T0' }));
    let clock = 0;
    const lines: string[] = [];
    let sleeps = 0;
    const release = await acquireHostLock({
      proxyRoot, command: 'update', pid: 6, isAlive: () => true,
      now: () => clock,
      sleep: async (ms) => { clock += ms; sleeps += 1; if (sleeps === 40) rmSync(path); },
      hooks: { onProgress: (m) => lines.push(m) },
    });
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]).toBe('Waiting for other install (pid 5, started T0) to finish');
    expect(readFileSync(path, 'utf8')).toContain('"pid":6');
    release();
  });

  it('takes over a stale lock (dead pid)', async () => {
    const proxyRoot = dir();
    const path = join(proxyRoot, HOST_LOCK_FILE);
    writeFileSync(path, JSON.stringify({ pid: 5, app: 'other', command: 'install', startedAt: 'T0' }));
    const release = await acquireHostLock({ proxyRoot, command: 'update', pid: 6, isAlive: () => false });
    expect(readFileSync(path, 'utf8')).toContain('"pid":6');
    release();
  });

  it('times out naming the holder', async () => {
    const proxyRoot = dir();
    writeFileSync(join(proxyRoot, HOST_LOCK_FILE), JSON.stringify({ pid: 5, app: 'other', command: 'install', startedAt: 'T0' }));
    let clock = 0;
    await expect(
      acquireHostLock({ proxyRoot, command: 'update', pid: 6, isAlive: () => true, timeoutMinutes: 1, now: () => clock, sleep: async (ms) => { clock += ms; } }),
    ).rejects.toThrow(/other install \(pid 5, started T0\)/);
  });

  it('--no-host-lock takes nothing', async () => {
    const proxyRoot = dir();
    const release = await acquireHostLock({ proxyRoot, command: 'update', disabled: true });
    expect(existsSync(join(proxyRoot, HOST_LOCK_FILE))).toBe(false);
    release();
  });

  it('does not deadlock when this process already holds it', async () => {
    const proxyRoot = dir();
    const outer = await acquireHostLock({ proxyRoot, command: 'update', pid: 9 });
    const inner = await acquireHostLock({ proxyRoot, command: 'update', pid: 9 });
    inner();
    expect(existsSync(join(proxyRoot, HOST_LOCK_FILE))).toBe(true);
    outer();
    expect(existsSync(join(proxyRoot, HOST_LOCK_FILE))).toBe(false);
  });
});
