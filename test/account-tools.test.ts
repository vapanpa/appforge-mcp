import { join } from 'node:path';
import { clearTokens } from '../src/core/jwt.js';
import { accountTools } from '../src/jobs/accounts.js';
import type { ToolContext } from '../src/core/tool.js';
import { ctxOf, ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir, testDeps } from './helpers/deps.js';
import { fakeAsc } from './helpers/fake-asc.js';
import { makeTestKey } from './helpers/keys.js';
import { ZERO_ISSUER as ISSUER } from './helpers/samples.js';

const byName = (n: string) => accountTools.find((t) => t.name === n)!;
let c: ToolContext;
let keyPath: string;

beforeEach(() => {
  clearTokens();
  const home = tempDir();
  c = ctxOf(testDeps({ env: { HOME: home } }));
  keyPath = makeTestKey(join(home, 'Downloads')).keyPath;
});

test('accounts_add then accounts_list never shows a full key id, issuer id or key path', async () => {
  await byName('accounts_add').run({ name: 'main', keyId: 'ABCDE12345', issuerId: ISSUER, keyPath }, c);
  const out = raw(await byName('accounts_list').run({}, c));
  expect(JSON.parse(out)).toEqual([
    { name: 'main', kind: 'team', keyId: '…2345', current: true, source: 'file' },
  ]);
  for (const secret of ['ABCDE12345', ISSUER, keyPath]) expect(out).not.toContain(secret);
});
test('accounts_add reports the account without echoing what was typed', async () => {
  const out = raw(await byName('accounts_add').run({ name: 'main', keyId: 'ABCDE12345', issuerId: ISSUER, keyPath }, c));
  for (const secret of ['ABCDE12345', ISSUER]) expect(out).not.toContain(secret);
});
test('accounts_remove previews first', async () => {
  await byName('accounts_add').run({ name: 'main', keyId: 'ABCDE12345', keyPath }, c);
  const p = text(await byName('accounts_remove').run({ name: 'main' }, c));
  expect(p.preview).toEqual({ removes: 'main', keyFile: 'kept on disk' });
});
test('auth_status reports each area', async () => {
  const fake = fakeAsc((req) =>
    req.url.pathname === '/v1/users'
      ? { status: 403, body: { errors: [{ code: 'FORBIDDEN_ERROR' }] } }
      : { status: 200, body: { data: [] } },
  );
  const r = text(await byName('auth_status').run({}, ctxWith(fake)));
  expect(r.areas).toEqual({ apps: 'ok', testflight: 'ok', users: 'not allowed', provisioning: 'ok' });
  expect(r.account).toEqual({ name: 'main', kind: 'team', keyId: '…2345', current: true, source: 'file' });
});
test('auth_status: a key Apple accepts, but not for one area, is reported per area', async () => {
  // Apple answers 401, not 403, when an individual key asks for provisioning.
  const fake = fakeAsc((req) =>
    req.url.pathname === '/v1/bundleIds'
      ? { status: 401, body: { errors: [{ code: 'NOT_AUTHORIZED' }] } }
      : { status: 200, body: { data: [] } },
  );
  const r = text(await byName('auth_status').run({}, ctxWith(fake)));
  expect(r.areas).toEqual({ apps: 'ok', testflight: 'ok', users: 'ok', provisioning: 'not allowed for this key' });
});
test('auth_status explains a rejected key', async () => {
  const fake = fakeAsc(() => ({ status: 401, body: { errors: [{ code: 'NOT_AUTHORIZED' }] } }));
  const r = await byName('auth_status').run({}, ctxWith(fake));
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('Apple did not accept this key (401).');
});
