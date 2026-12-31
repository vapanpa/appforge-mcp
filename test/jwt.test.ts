import { verify, type KeyObject } from 'node:crypto';
import { clearTokens, getToken, signToken } from '../src/core/jwt.js';
import type { Account } from '../src/core/config.js';
import { tempDir, testDeps } from './helpers/deps.js';
import { makeTestKey } from './helpers/keys.js';
import { ZERO_ISSUER as ISSUER } from './helpers/samples.js';

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
let team: Account;
let individual: Account;
let publicKey: KeyObject;

beforeEach(() => {
  clearTokens();
  const key = makeTestKey(tempDir());
  publicKey = key.publicKey;
  team = { name: 'team', keyId: 'ABCDE12345', issuerId: ISSUER, keyPath: key.keyPath };
  individual = { name: 'me', keyId: 'ABCDE12345', keyPath: key.keyPath };
});

test('a team token has the right header, claims and a valid ES256 signature', () => {
  const { token, expiresAt } = signToken(team, 1_800_000_000_000);
  const [h, p, s] = token.split('.');
  expect(decode(h!)).toEqual({ alg: 'ES256', kid: 'ABCDE12345', typ: 'JWT' });
  expect(decode(p!)).toEqual({
    iss: ISSUER,
    iat: 1_800_000_000,
    exp: 1_800_000_900,
    aud: 'appstoreconnect-v1',
  });
  expect(expiresAt).toBe(1_800_000_900);
  expect(
    verify(
      'sha256',
      Buffer.from(`${h}.${p}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(s!, 'base64url'),
    ),
  ).toBe(true);
});
test('an individual token uses sub "user" and no issuer', () => {
  expect(decode(signToken(individual, 1_800_000_000_000).token.split('.')[1]!)).toEqual({
    sub: 'user',
    iat: 1_800_000_000,
    exp: 1_800_000_900,
    aud: 'appstoreconnect-v1',
  });
});
test('getToken reuses a token, then re-signs 60 seconds before expiry', () => {
  let now = 1_800_000_000_000;
  const deps = testDeps({ now: () => now });
  const first = getToken(deps, team);
  now += 839_000;
  expect(getToken(deps, team)).toBe(first);
  now += 2_000;
  expect(getToken(deps, team)).not.toBe(first);
});
