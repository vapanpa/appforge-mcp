/**
 * App Store Connect accounts: which keys exist and which one is in use.
 * Shape adapted from devinwang/app-store-connect-mcp src/auth/account-store.ts (MIT).
 * Only the path to a key is stored, never the key.
 */
import { createPrivateKey } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { ensurePrivateDir, loadConfig, saveConfig, type Account, type Config } from './config.js';
import { homeDir, type Deps } from './deps.js';

export type { Account } from './config.js';

export interface PublicAccount {
  name: string;
  kind: 'team' | 'individual';
  /** Only the last 4 characters. */
  keyId: string;
  current: boolean;
  source: 'file' | 'env';
}

export interface AddAccountInput {
  name: string;
  keyId: string;
  issuerId?: string;
  keyPath: string;
  vendorNumber?: string;
  moveKey?: boolean;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
// Team key IDs are 10 characters. Individual keys have longer ones (12 seen), so the length is not fixed.
const KEY_ID_RE = /^[A-Z0-9]{8,20}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_KEY_BYTES = 10_000;
const NO_ACCOUNT =
  'No App Store Connect account is set up. Use accounts_add, or set ASC_KEY_ID and ASC_PRIVATE_KEY_PATH (and ASC_ISSUER_ID for a team key).';

export function expandPath(deps: Deps, path: string): string {
  if (path === '~') return homeDir(deps.env);
  if (path.startsWith('~/')) return join(homeDir(deps.env), path.slice(2));
  return isAbsolute(path) ? path : resolve(path);
}

function insideGitTree(file: string): boolean {
  let real = file;
  try {
    real = realpathSync(file);
  } catch {
    // A file that is not there is reported elsewhere.
  }
  let dir = dirname(real);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

function checkKeyFile(file: string): void {
  if (!existsSync(file) || !statSync(file).isFile()) {
    throw new Error('There is no key file at that path.');
  }
  const notAKey = new Error(`${basename(file)} is not a .p8 private key.`);
  if (statSync(file).size > MAX_KEY_BYTES) throw notAKey;
  try {
    const key = createPrivateKey(readFileSync(file));
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw notAKey;
    }
  } catch {
    throw notAKey;
  }
}

function moveIntoKeysFolder(deps: Deps, file: string): string {
  const keysDir = join(deps.configDir, 'keys');
  ensurePrivateDir(deps.configDir);
  ensurePrivateDir(keysDir);
  const target = join(keysDir, basename(file));
  if (target === file) return target;
  const bytes = readFileSync(file);
  if (existsSync(target)) {
    if (!readFileSync(target).equals(bytes)) {
      throw new Error(
        `A different key called ${basename(file)} is already in the private keys folder. Rename one of them first.`,
      );
    }
  } else {
    copyFileSync(file, target);
  }
  chmodSync(target, 0o600);
  if (!readFileSync(target).equals(bytes)) {
    throw new Error('The key did not copy correctly, so the original was left where it is.');
  }
  unlinkSync(file);
  return target;
}

function toPublic(account: Account, config: Config, source: 'file' | 'env'): PublicAccount {
  return {
    name: account.name,
    kind: account.issuerId ? 'team' : 'individual',
    keyId: `…${account.keyId.slice(-4)}`,
    current: source === 'env' ? true : config.current === account.name,
    source,
  };
}

function envAccount(deps: Deps): Account | null {
  const { ASC_KEY_ID, ASC_PRIVATE_KEY_PATH, ASC_ISSUER_ID, ASC_VENDOR_NUMBER } = deps.env;
  if (!ASC_KEY_ID || !ASC_PRIVATE_KEY_PATH) return null;
  if (insideGitTree(expandPath(deps, ASC_PRIVATE_KEY_PATH))) {
    throw new Error('ASC_PRIVATE_KEY_PATH points at a key inside a git repository. Move the key out of the repository first.');
  }
  return {
    name: 'env',
    keyId: ASC_KEY_ID,
    ...(ASC_ISSUER_ID ? { issuerId: ASC_ISSUER_ID } : {}),
    keyPath: expandPath(deps, ASC_PRIVATE_KEY_PATH),
    ...(ASC_VENDOR_NUMBER ? { vendorNumber: ASC_VENDOR_NUMBER } : {}),
  };
}

export function publicAccount(deps: Deps, account: Account): PublicAccount {
  return toPublic(account, loadConfig(deps), account.name === 'env' ? 'env' : 'file');
}

export function listAccounts(deps: Deps): PublicAccount[] {
  const config = loadConfig(deps);
  const env = envAccount(deps);
  const pinned = Boolean(deps.env.ASC_ACCOUNT);
  const fromFile = config.accounts.map((a) => {
    const pub = toPublic(a, config, 'file');
    if (pinned) pub.current = a.name === deps.env.ASC_ACCOUNT;
    else if (env) pub.current = false;
    return pub;
  });
  return env ? [...fromFile, { ...toPublic(env, config, 'env'), current: !pinned }] : fromFile;
}

export function addAccount(deps: Deps, input: AddAccountInput): PublicAccount {
  if (!NAME_RE.test(input.name) || input.name === 'env') {
    throw new Error(
      'The account name must be 1 to 32 lower-case letters, digits, hyphens or underscores, and cannot be "env".',
    );
  }
  if (!KEY_ID_RE.test(input.keyId)) {
    throw new Error('The key ID is the short code of capital letters and digits shown next to the key in App Store Connect (10 characters for a team key).');
  }
  if (input.issuerId !== undefined && !UUID_RE.test(input.issuerId)) {
    throw new Error('The issuer ID must look like 00000000-0000-0000-0000-000000000000.');
  }
  const config = loadConfig(deps);
  if (config.accounts.some((a) => a.name === input.name)) {
    throw new Error(`There is already an account called ${input.name}.`);
  }
  let keyPath = expandPath(deps, input.keyPath);
  checkKeyFile(keyPath);
  if (input.moveKey) {
    keyPath = moveIntoKeysFolder(deps, keyPath);
  } else if (insideGitTree(keyPath)) {
    throw new Error(
      'That key is inside a git repository. Move it out, or pass moveKey to have it moved to the private keys folder.',
    );
  }
  const account: Account = {
    name: input.name,
    keyId: input.keyId,
    ...(input.issuerId ? { issuerId: input.issuerId } : {}),
    keyPath,
    ...(input.vendorNumber ? { vendorNumber: input.vendorNumber } : {}),
  };
  const next: Config = { ...config, accounts: [...config.accounts, account] };
  if (!next.current) next.current = account.name;
  saveConfig(deps, next);
  return toPublic(account, next, 'file');
}

export function useAccount(deps: Deps, name: string): PublicAccount {
  const config = loadConfig(deps);
  const account = config.accounts.find((a) => a.name === name);
  if (!account) throw new Error(`There is no account called ${name}.`);
  const next = { ...config, current: name };
  saveConfig(deps, next);
  return toPublic(account, next, 'file');
}

/** Forgets an account. The key file stays on disk. */
export function removeAccount(deps: Deps, name: string): void {
  const config = loadConfig(deps);
  if (!config.accounts.some((a) => a.name === name)) {
    throw new Error(`There is no account called ${name}.`);
  }
  const accounts = config.accounts.filter((a) => a.name !== name);
  const next: Config = { ...config, accounts };
  if (config.current === name) {
    if (accounts[0]) next.current = accounts[0].name;
    else delete next.current;
  }
  saveConfig(deps, next);
}

/** The account to use for a request: pin, then env key, then current, then the only one. */
export function resolveAccount(deps: Deps): Account {
  const config = loadConfig(deps);
  const pin = deps.env.ASC_ACCOUNT;
  let account: Account | undefined;
  if (pin) {
    account = config.accounts.find((a) => a.name === pin);
    if (!account) throw new Error(`ASC_ACCOUNT names an account called ${pin}, and there is none.`);
  } else {
    account =
      envAccount(deps) ??
      config.accounts.find((a) => a.name === config.current) ??
      (config.accounts.length === 1 ? config.accounts[0] : undefined);
  }
  if (!account) throw new Error(NO_ACCOUNT);
  if (!existsSync(account.keyPath)) {
    throw new Error(`The key file for account ${account.name} is missing.`);
  }
  return account;
}
