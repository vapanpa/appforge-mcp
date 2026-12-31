import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deps } from '../../src/core/deps.js';

export function tempDir(prefix = 'appforge-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Deps that touch nothing real: temp config folder, no network, fixed clock. */
export function testDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    env: {},
    configDir: join(tempDir(), 'appforge'),
    fetch: (async () => {
      throw new Error('no network in tests');
    }) as typeof fetch,
    now: () => 1_800_000_000_000,
    sleep: async () => {},
    dnsLookup: async () => {
      throw new Error('no DNS in tests');
    },
    uploadPart: async () => {
      throw new Error('no uploads in tests');
    },
    ...overrides,
  };
}
