/**
 * Finds things that must never be committed: key files, private key blocks,
 * signed tokens, and issuer IDs.
 */

export type SecretRule = 'p8-file' | 'pem-key' | 'jwt' | 'issuer-id';

export interface SecretFinding {
  path: string;
  rule: SecretRule;
  line: number;
}

// Also matches the unlabelled PKCS#8 form that .p8 files use.
export const PEM_PATTERN =
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g;
// From devinwang/app-store-connect-mcp src/utils/redact.ts (MIT).
export const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;

const ISSUER_PATTERN =
  /issuer.{0,40}?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split('\n').length;
}

export function findSecrets(
  files: { path: string; content: string }[],
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { path, content } of files) {
    if (path.toLowerCase().endsWith('.p8')) {
      findings.push({ path, rule: 'p8-file', line: 1 });
    }
    for (const m of content.matchAll(PEM_PATTERN)) {
      findings.push({ path, rule: 'pem-key', line: lineOf(content, m.index) });
    }
    for (const m of content.matchAll(JWT_PATTERN)) {
      findings.push({ path, rule: 'jwt', line: lineOf(content, m.index) });
    }
    for (const m of content.matchAll(ISSUER_PATTERN)) {
      if (m[1]?.toLowerCase() === ZERO_UUID) continue;
      findings.push({ path, rule: 'issuer-id', line: lineOf(content, m.index) });
    }
  }
  return findings;
}
