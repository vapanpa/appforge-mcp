import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Writes a fresh throwaway P-256 key as PKCS#8 PEM, the form of a .p8 file. */
export function makeTestKey(
  dir: string,
  fileName = 'ApiKey_ABCDE12345.p8',
): { keyPath: string; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  mkdirSync(dir, { recursive: true });
  const keyPath = join(dir, fileName);
  writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o644 });
  return { keyPath, publicKey };
}
