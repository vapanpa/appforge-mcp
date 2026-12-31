import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseProfile, type Profile } from './schema.js';

export const PROFILE_FILE = 'appforge.json';

export function profilePath(projectDir: string): string {
  return join(projectDir, PROFILE_FILE);
}

export function profileExists(projectDir: string): boolean {
  return existsSync(profilePath(projectDir));
}

export function loadProfile(projectDir: string): Profile {
  const file = profilePath(projectDir);
  if (!existsSync(file)) {
    throw new Error(`There is no ${PROFILE_FILE} in ${projectDir}. Run profile_init on that folder first.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`${file} is not valid JSON. Fix it by hand; nothing was changed.`);
  }
  return parseProfile(parsed, file);
}

export function saveProfile(projectDir: string, profile: Profile): void {
  const file = profilePath(projectDir);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n');
  renameSync(tmp, file);
}
