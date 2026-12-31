import { lookup } from 'node:dns/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pinnedUpload, type UploadTransport } from './upload/pinned.js';
import type { DnsLookup } from './upload/validate.js';

/** Everything the server needs from the outside world, so tests can swap it. */
export interface Deps {
  env: Record<string, string | undefined>;
  configDir: string;
  fetch: typeof fetch;
  /** Milliseconds since the epoch. */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Resolves a host name to every address it has. */
  dnsLookup: DnsLookup;
  /** Sends one upload part to already-checked addresses. */
  uploadPart: UploadTransport;
}

export function homeDir(env: Record<string, string | undefined>): string {
  return env.HOME || homedir();
}

export function defaultDeps(): Deps {
  const env = process.env;
  return {
    env,
    configDir: env.APPFORGE_CONFIG_DIR || join(homeDir(env), '.config', 'appforge'),
    fetch: globalThis.fetch,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    dnsLookup: async (host) =>
      (await lookup(host, { all: true })).map((a) => ({
        address: a.address,
        family: a.family === 6 ? 6 : 4,
      })),
    uploadPart: pinnedUpload,
  };
}
