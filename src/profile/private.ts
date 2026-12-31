/** Details that stay out of the app's repository: review contact, demo passwords, tester lists, state. */
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrivateDir, loadConfig, saveConfig, type Config } from '../core/config.js';
import type { Deps } from '../core/deps.js';

export interface Contact {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
}

export interface Tester {
  email: string;
  firstName?: string;
  lastName?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

export function getContact(config: Config): Contact | undefined {
  const c = config.contact;
  if (!isRecord(c)) return undefined;
  const firstName = str(c.firstName);
  const lastName = str(c.lastName);
  const phone = str(c.phone);
  const email = str(c.email);
  return firstName && lastName && phone && email ? { firstName, lastName, phone, email } : undefined;
}

export function setContact(deps: Deps, contact: Contact): void {
  saveConfig(deps, { ...loadConfig(deps), contact });
}

export function getDemoPassword(config: Config, bundleId: string): string | undefined {
  return isRecord(config.demoPasswords) ? str(config.demoPasswords[bundleId]) : undefined;
}

export function getTesters(config: Config, bundleId: string, group: string): Tester[] {
  const forApp = isRecord(config.testers) ? config.testers[bundleId] : undefined;
  const list = isRecord(forApp) ? forApp[group] : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((t) => {
    if (!isRecord(t) || !str(t.email)) return [];
    const firstName = str(t.firstName);
    const lastName = str(t.lastName);
    return [{ email: String(t.email), ...(firstName ? { firstName } : {}), ...(lastName ? { lastName } : {}) }];
  });
}

/** Saves a group's tester list, one entry per email address. */
export function setTesters(deps: Deps, bundleId: string, group: string, testers: Tester[]): void {
  const config = loadConfig(deps);
  const seen = new Set<string>();
  const unique = testers.filter((t) => {
    const key = t.email.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const all = isRecord(config.testers) ? config.testers : {};
  const forApp = isRecord(all[bundleId]) ? (all[bundleId] as Record<string, unknown>) : {};
  saveConfig(deps, { ...config, testers: { ...all, [bundleId]: { ...forApp, [group]: unique } } });
}

/** What appforge remembers between runs. Nothing secret, but kept private anyway. */
export interface State {
  /** Fingerprint of the App Privacy answers at the last successful submission, by bundle ID. */
  privacy?: Record<string, string>;
  [other: string]: unknown;
}

export function statePath(deps: Deps): string {
  return join(deps.configDir, 'state.json');
}

export function loadState(deps: Deps): State {
  const file = statePath(deps);
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isRecord(parsed) ? (parsed as State) : {};
  } catch {
    return {};
  }
}

export function saveState(deps: Deps, state: State): void {
  ensurePrivateDir(deps.configDir);
  const file = statePath(deps);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}
