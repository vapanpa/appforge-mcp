/**
 * Strips secrets from anything on its way out of the server.
 * JWT and bearer patterns are from devinwang/app-store-connect-mcp
 * src/utils/redact.ts (MIT). The PEM pattern is wider than that source's:
 * it also matches the unlabelled PKCS#8 form, which is what a .p8 holds.
 */

const PEM_RE =
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g;
const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g;

const SECRET_KEY_RE = /password|secret|private[_-]?key|authorization|api[_-]?key/i;
const SECRET_KEY_EXACT = new Set(['token', 'jwt', 'bearer']);

export function redact(input: unknown): string {
  const s = typeof input === 'string' ? input : String(input);
  return s
    .replace(PEM_RE, '[REDACTED PRIVATE KEY]')
    .replace(JWT_RE, '[REDACTED JWT]')
    .replace(BEARER_RE, 'Bearer [REDACTED]');
}

function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key) || SECRET_KEY_EXACT.has(key.toLowerCase());
}

/** Redacts every string in a value, and whole values whose field name is secret. */
export function redactDeep<T>(value: T): T {
  if (value == null) return value;
  if (typeof value === 'string') return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as unknown as T;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) && v != null ? '[REDACTED]' : redactDeep(v);
    }
    return out as T;
  }
  return value;
}
