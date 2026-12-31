/**
 * Downloads Apple's current App Store Connect OpenAPI spec into spec/.
 * Adapted from devinwang/app-store-connect-mcp scripts/download-spec.ts (MIT).
 * After a refresh, run `npm run catalog` and the tests.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SPEC_URL =
  'https://developer.apple.com/sample-code/app-store-connect/app-store-connect-openapi-specification.zip';
const SPEC_DIR = 'spec';
const ZIP_PATH = join(SPEC_DIR, 'asc-openapi.zip');
const JSON_DEST = join(SPEC_DIR, 'app-store-connect-openapi.json');

mkdirSync(SPEC_DIR, { recursive: true });
console.log(`Fetching ${SPEC_URL}`);
const res = await fetch(SPEC_URL, { headers: { 'user-agent': 'appforge-mcp spec refresh' } });
if (res.status !== 200) throw new Error(`Unexpected HTTP ${res.status} from Apple`);
writeFileSync(ZIP_PATH, Buffer.from(await res.arrayBuffer()));

// The system unzip avoids a zip dependency. No shell is involved.
execFileSync('unzip', ['-o', ZIP_PATH, '-d', SPEC_DIR], { stdio: 'inherit' });
const extracted = join(SPEC_DIR, 'openapi.oas.json');
if (existsSync(extracted)) renameSync(extracted, JSON_DEST);
rmSync(join(SPEC_DIR, '__MACOSX'), { recursive: true, force: true });
rmSync(ZIP_PATH, { force: true });
console.log(`Wrote ${JSON_DEST} (${(statSync(JSON_DEST).size / 1024 / 1024).toFixed(2)} MB)`);
