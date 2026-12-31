import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { testDeps } from './helpers/deps.js';

test('a missing file loads as empty', () => {
  expect(loadConfig(testDeps())).toEqual({ version: 1, accounts: [] });
});
test('saves with private permissions and keeps keys it does not know', () => {
  const deps = testDeps();
  saveConfig(deps, { version: 1, accounts: [], contact: { email: 'a@b.c' } });
  expect(statSync(join(deps.configDir, 'config.json')).mode & 0o777).toBe(0o600);
  expect(statSync(deps.configDir).mode & 0o777).toBe(0o700);
  expect(loadConfig(deps).contact).toEqual({ email: 'a@b.c' });
});
test('a broken file is reported and left untouched', () => {
  const deps = testDeps();
  const file = join(deps.configDir, 'config.json');
  mkdirSync(deps.configDir, { recursive: true });
  writeFileSync(file, '{ not json');
  expect(() => loadConfig(deps)).toThrow(
    `${file} is not valid JSON. Fix or remove it; nothing was changed.`,
  );
  expect(readFileSync(file, 'utf8')).toBe('{ not json');
});

test('a config file made by hand is tightened to private when it is read', () => {
  const deps = testDeps();
  const file = join(deps.configDir, 'config.json');
  mkdirSync(deps.configDir, { recursive: true });
  writeFileSync(file, JSON.stringify({ demoPasswords: { 'com.example.app': 'x' } }), { mode: 0o644 });
  loadConfig(deps);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});
