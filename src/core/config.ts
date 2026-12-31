import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { Deps } from './deps.js';

/** One App Store Connect API key. No issuerId means an individual key. */
export interface Account {
  name: string;
  keyId: string;
  issuerId?: string;
  keyPath: string;
  vendorNumber?: string;
}

/** The private config file. Later features add their own top-level keys. */
export interface Config {
  version: 1;
  current?: string;
  accounts: Account[];
  [other: string]: unknown;
}

export function configPath(deps: Deps): string {
  return join(deps.configDir, 'config.json');
}

export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function loadConfig(deps: Deps): Config {
  const file = configPath(deps);
  if (!existsSync(file)) return { version: 1, accounts: [] };
  // The file may have been made by hand (the demo password is typed into it), so make sure only its owner can read it.
  try {
    if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
  } catch {
    // Not ours to change (another owner, a read-only disk): reading it still works.
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON. Fix or remove it; nothing was changed.`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} is not valid JSON. Fix or remove it; nothing was changed.`);
  }
  const config = parsed as Config;
  return { ...config, version: 1, accounts: Array.isArray(config.accounts) ? config.accounts : [] };
}

export function saveConfig(deps: Deps, config: Config): void {
  ensurePrivateDir(deps.configDir);
  const file = configPath(deps);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}
