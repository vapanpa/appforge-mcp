/**
 * Fails when a tracked file holds something that looks like a secret.
 * Prints where, never what.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { findSecrets } from './lib/secret-scan.js';

const SKIP_CONTENT = [/^spec\//, /^catalog\//, /^package-lock\.json$/];
const MAX_BYTES = 1_000_000;

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

const files = tracked.map((path) => {
  let content = '';
  try {
    const skip = SKIP_CONTENT.some((re) => re.test(path)) || statSync(path).size > MAX_BYTES;
    if (!skip) content = readFileSync(path, 'utf8');
  } catch {
    // Deleted but still listed: nothing to scan.
  }
  return { path, content };
});

const findings = findSecrets(files);
for (const f of findings) console.error(`${f.path}:${f.line} ${f.rule}`);
if (findings.length > 0) {
  console.error(`\n${findings.length} possible secret(s) in tracked files. Remove them before committing.`);
  process.exit(1);
}
