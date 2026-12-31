/**
 * Signs the short-lived tokens App Store Connect asks for.
 * Team key:       { iss, iat, exp, aud }
 * Individual key: { sub: "user", iat, exp, aud }
 * The key file is read at signing time and never kept, logged or returned.
 */
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Account } from './config.js';
import type { Deps } from './deps.js';

const AUDIENCE = 'appstoreconnect-v1';
// Apple refuses a token that expires more than 20 minutes ahead by its own clock,
// so a full 20 minutes fails whenever this computer's clock runs a few seconds fast.
const LIFETIME_SECONDS = 900;
const REFRESH_MARGIN_SECONDS = 60;

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function signToken(account: Account, nowMs: number): { token: string; expiresAt: number } {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + LIFETIME_SECONDS;
  const header = { alg: 'ES256', kid: account.keyId, typ: 'JWT' };
  const payload = account.issuerId
    ? { iss: account.issuerId, iat, exp, aud: AUDIENCE }
    : { sub: 'user', iat, exp, aud: AUDIENCE };
  const signingInput = `${b64(header)}.${b64(payload)}`;
  const key = createPrivateKey(readFileSync(account.keyPath));
  const signature = sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return { token: `${signingInput}.${signature.toString('base64url')}`, expiresAt: exp };
}

const cache = new Map<string, { token: string; expiresAt: number }>();

export function getToken(deps: Deps, account: Account): string {
  const id = `${account.name}:${account.keyId}:${account.issuerId ?? ''}:${account.keyPath}`;
  const nowSeconds = Math.floor(deps.now() / 1000);
  const cached = cache.get(id);
  if (cached && cached.expiresAt - REFRESH_MARGIN_SECONDS > nowSeconds) return cached.token;
  const fresh = signToken(account, deps.now());
  cache.set(id, fresh);
  return fresh.token;
}

export function clearTokens(): void {
  cache.clear();
}
