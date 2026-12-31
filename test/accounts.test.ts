import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  addAccount,
  listAccounts,
  removeAccount,
  resolveAccount,
  useAccount,
} from '../src/core/accounts.js';
import type { Deps } from '../src/core/deps.js';
import { tempDir, testDeps } from './helpers/deps.js';
import { makeTestKey } from './helpers/keys.js';
import { ZERO_ISSUER as ISSUER } from './helpers/samples.js';

let deps: Deps;
let keyPath: string;
let home: string;

beforeEach(() => {
  home = tempDir();
  deps = testDeps({ env: { HOME: home } });
  keyPath = makeTestKey(join(home, 'Downloads')).keyPath;
});

test('adds a team account and shows only the last 4 of the key id', () => {
  expect(addAccount(deps, { name: 'main', keyId: 'ABCDE12345', issuerId: ISSUER, keyPath })).toEqual({
    name: 'main',
    kind: 'team',
    keyId: '…2345',
    current: true,
    source: 'file',
  });
});
test('an account without an issuer id is an individual key', () => {
  expect(addAccount(deps, { name: 'me', keyId: 'ABCDE12345', keyPath }).kind).toBe('individual');
});
test('expands ~ and relative key paths', () => {
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath: '~/Downloads/ApiKey_ABCDE12345.p8' });
  expect(resolveAccount(deps).keyPath).toBe(join(home, 'Downloads', 'ApiKey_ABCDE12345.p8'));
});
test('refuses a key inside a git working tree', () => {
  const repo = join(home, 'project');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const inRepoKey = makeTestKey(join(repo, 'keys')).keyPath;
  expect(() => addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath: inRepoKey })).toThrow(
    'That key is inside a git repository. Move it out, or pass moveKey to have it moved to the private keys folder.',
  );
});
test('moveKey moves the key into the private keys folder', () => {
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath, moveKey: true });
  const moved = join(deps.configDir, 'keys', basename(keyPath));
  expect(existsSync(keyPath)).toBe(false);
  expect(statSync(moved).mode & 0o777).toBe(0o600);
  expect(statSync(join(deps.configDir, 'keys')).mode & 0o777).toBe(0o700);
  expect(resolveAccount(deps).keyPath).toBe(moved);
});
test('moveKey also rescues a key from inside a git working tree', () => {
  const repo = join(home, 'project');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const inRepoKey = makeTestKey(repo).keyPath;
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath: inRepoKey, moveKey: true });
  expect(existsSync(inRepoKey)).toBe(false);
});
test('refuses a file that is not a P-256 private key', () => {
  const bad = join(home, 'bad.p8');
  writeFileSync(bad, 'hello');
  expect(() => addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath: bad })).toThrow(
    'is not a .p8 private key',
  );
});
test('refuses a key file that does not exist', () => {
  expect(() =>
    addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath: join(home, 'nope.p8') }),
  ).toThrow('There is no key file at that path.');
});
test('refuses bad names, key ids, issuer ids and duplicates', () => {
  expect(() => addAccount(deps, { name: 'Main!', keyId: 'ABCDE12345', keyPath })).toThrow('name');
  expect(() => addAccount(deps, { name: 'main', keyId: 'abc', keyPath })).toThrow('key ID');
  expect(() =>
    addAccount(deps, { name: 'main', keyId: 'ABCDE12345', issuerId: 'not-a-uuid', keyPath }),
  ).toThrow('issuer ID');
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath });
  expect(() => addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath })).toThrow(
    'There is already an account called main.',
  );
});
test('resolve order: ASC_ACCOUNT pin, then env key, then current, then the only account', () => {
  const other = makeTestKey(join(home, 'Downloads'), 'ApiKey_ZZZZZ99999.p8').keyPath;
  addAccount(deps, { name: 'one', keyId: 'ABCDE12345', keyPath });
  expect(resolveAccount(deps).name).toBe('one'); // the only account, and current
  addAccount(deps, { name: 'two', keyId: 'ZZZZZ99999', keyPath: other });
  expect(resolveAccount(deps).name).toBe('one'); // current
  useAccount(deps, 'two');
  expect(resolveAccount(deps).name).toBe('two');
  const withEnv = { ...deps, env: { ...deps.env, ASC_KEY_ID: 'ENVKE12345', ASC_PRIVATE_KEY_PATH: other } };
  expect(resolveAccount(withEnv)).toMatchObject({ name: 'env', keyId: 'ENVKE12345' });
  const pinned = { ...withEnv, env: { ...withEnv.env, ASC_ACCOUNT: 'one' } };
  expect(resolveAccount(pinned).name).toBe('one');
  expect(() => resolveAccount({ ...deps, env: { ...deps.env, ASC_ACCOUNT: 'nope' } })).toThrow(
    'ASC_ACCOUNT names an account called nope, and there is none.',
  );
});
test('resolve with nothing set up says what to do', () => {
  expect(() => resolveAccount(testDeps())).toThrow(
    'No App Store Connect account is set up. Use accounts_add, or set ASC_KEY_ID and ASC_PRIVATE_KEY_PATH (and ASC_ISSUER_ID for a team key).',
  );
});
test('removing an account leaves its key file in place', () => {
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath });
  removeAccount(deps, 'main');
  expect(existsSync(keyPath)).toBe(true);
  expect(listAccounts(deps)).toEqual([]);
});
test('a resolved account whose key file has gone says so', () => {
  const gone = makeTestKey(join(home, 'tmpkeys')).keyPath;
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', keyPath: gone });
  unlinkSync(gone);
  expect(() => resolveAccount(deps)).toThrow('The key file for account main is missing.');
});

test('a key named by environment variable is refused too when it sits inside a git working tree', () => {
  const repo = join(home, 'project2');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const inRepoKey = makeTestKey(join(repo, 'keys')).keyPath;
  const envDeps = testDeps({ env: { ...deps.env, ASC_KEY_ID: 'ABCDE12345', ASC_PRIVATE_KEY_PATH: inRepoKey }, configDir: deps.configDir });
  expect(() => resolveAccount(envDeps)).toThrow('ASC_PRIVATE_KEY_PATH points at a key inside a git repository. Move the key out of the repository first.');
});

test('accepts the longer key ID that Apple gives an individual key', () => {
  // Team key IDs are 10 characters; individual keys have been seen with 12.
  expect(addAccount(deps, { name: 'me', keyId: 'ABCDE12345Z9', keyPath })).toMatchObject({ kind: 'individual', keyId: '…45Z9' });
  expect(() => addAccount(deps, { name: 'other', keyId: 'abcde12345', keyPath })).toThrow('key ID');
  expect(() => addAccount(deps, { name: 'other', keyId: '-----BEGIN PRIVATE KEY-----', keyPath })).toThrow('key ID');
});
