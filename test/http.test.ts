import { ascRequest } from '../src/core/http.js';
import { clearTokens } from '../src/core/jwt.js';
import { depsWithAccount, fakeAsc } from './helpers/fake-asc.js';

beforeEach(() => clearTokens());

test('fills path parameters, encodes the query and sends a bearer token', async () => {
  const fake = fakeAsc(() => ({ status: 200, body: { data: [] } }));
  await ascRequest(depsWithAccount(fake), {
    method: 'GET',
    path: '/v1/apps/{id}/builds',
    pathParams: { id: 'a/b' },
    query: { 'filter[platform]': ['IOS', 'MAC_OS'], limit: 5, sort: undefined },
  });
  expect(fake.calls[0]!.url).toBe(
    'https://api.appstoreconnect.apple.com/v1/apps/a%2Fb/builds?filter%5Bplatform%5D=IOS%2CMAC_OS&limit=5',
  );
  expect(fake.calls[0]!.authorization).toMatch(/^Bearer eyJ/);
});
test('sends a JSON body with a content type', async () => {
  const fake = fakeAsc((req) => ({ status: 201, body: { got: req.headers.get('content-type') } }));
  const res = await ascRequest(depsWithAccount(fake), { method: 'POST', path: '/v1/x', body: { a: 1 } });
  expect(res.body).toEqual({ got: 'application/json' });
  expect(fake.calls[0]!.body).toEqual({ a: 1 });
});
test('retries 429 and 503 up to 3 times, waiting as Retry-After says', async () => {
  const waits: number[] = [];
  let n = 0;
  const fake = fakeAsc(() =>
    ++n < 3 ? { status: 429, headers: { 'retry-after': '2' } } : { status: 200, body: {} },
  );
  await ascRequest(
    depsWithAccount(fake, { sleep: async (ms) => void waits.push(ms) }),
    { method: 'GET', path: '/v1/apps' },
  );
  expect(waits).toEqual([2000, 2000]);
  expect(fake.calls.length).toBe(3);
});
test('gives up after 3 retries with the last status', async () => {
  const fake = fakeAsc(() => ({ status: 503 }));
  await expect(
    ascRequest(depsWithAccount(fake), { method: 'GET', path: '/v1/apps' }),
  ).rejects.toMatchObject({ status: 503 });
  expect(fake.calls.length).toBe(4);
});
test('turns an Apple error body into AscHttpError', async () => {
  const fake = fakeAsc(() => ({
    status: 409,
    headers: { 'x-request-id': 'REQ1' },
    body: { errors: [{ code: 'STATE_ERROR', title: 'T', detail: 'D' }] },
  }));
  await expect(
    ascRequest(depsWithAccount(fake), {
      method: 'PATCH',
      path: '/v1/apps/{id}',
      pathParams: { id: '1' },
      body: {},
    }),
  ).rejects.toMatchObject({
    status: 409,
    requestId: 'REQ1',
    path: '/v1/apps/1',
    errors: [{ code: 'STATE_ERROR', title: 'T', detail: 'D' }],
  });
});
test('on 401, signs a fresh token and tries once more, then explains', async () => {
  const fake = fakeAsc(() => ({ status: 401, body: { errors: [{ code: 'NOT_AUTHORIZED' }] } }));
  await expect(ascRequest(depsWithAccount(fake), { method: 'GET', path: '/v1/apps' })).rejects.toThrow(
    "Apple did not accept this key (401). Check that it is an App Store Connect API key, that the key ID and issuer ID belong to it, that the key has not been revoked, and that this computer's clock is right. If other calls work with this key, it is not allowed to use this part of the API (an individual key cannot reach provisioning, for example).",
  );
  expect(fake.calls.length).toBe(2);
});
test('a missing path parameter is an error before any request', async () => {
  const fake = fakeAsc(() => ({ status: 200 }));
  await expect(
    ascRequest(depsWithAccount(fake), { method: 'GET', path: '/v1/apps/{id}' }),
  ).rejects.toThrow('missing path parameter: id');
  expect(fake.calls.length).toBe(0);
});
test("follows nextUrl only on Apple's host", async () => {
  const fake = fakeAsc(() => ({ status: 200, body: {} }));
  const deps = depsWithAccount(fake);
  await ascRequest(deps, {
    method: 'GET',
    nextUrl: 'https://api.appstoreconnect.apple.com/v1/apps?cursor=x',
  });
  for (const bad of [
    'https://evil.example/v1/apps',
    'http://api.appstoreconnect.apple.com/v1/apps',
    'https://api.appstoreconnect.apple.com.evil.example/v1',
    'not a url',
  ]) {
    await expect(ascRequest(deps, { method: 'GET', nextUrl: bad })).rejects.toThrow(
      'Refusing to follow a paging link that is not on api.appstoreconnect.apple.com',
    );
  }
  expect(fake.calls.length).toBe(1);
});
test('returns raw bytes when asked', async () => {
  const fake = fakeAsc(() => ({ status: 200, body: new Uint8Array([1, 2, 3]) }));
  const res = await ascRequest<Buffer>(depsWithAccount(fake), {
    method: 'GET',
    path: '/v1/salesReports',
    accept: 'application/a-gzip',
    raw: true,
  });
  expect([...res.body]).toEqual([1, 2, 3]);
});

test('a change is never sent twice: POST is not retried on 504 or on a dropped connection', async () => {
  const gateway = fakeAsc(() => ({ status: 504 }));
  await expect(ascRequest(depsWithAccount(gateway), { method: 'POST', path: '/v1/appScreenshots', body: {} })).rejects.toMatchObject({ status: 504 });
  expect(gateway.calls.length).toBe(1);

  const dropped = fakeAsc(() => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  });
  await expect(ascRequest(depsWithAccount(dropped), { method: 'PATCH', path: '/v1/reviewSubmissions/{id}', pathParams: { id: '1' }, body: {} })).rejects.toThrow(
    'App Store Connect did not answer PATCH /v1/reviewSubmissions/1, so it is not known whether the change went through. Check before trying again.',
  );
  expect(dropped.calls.length).toBe(1);

  const timedOut = fakeAsc(() => {
    throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
  });
  await expect(ascRequest(depsWithAccount(timedOut), { method: 'DELETE', path: '/v1/appScreenshots/{id}', pathParams: { id: '1' } })).rejects.toThrow('it is not known whether the change went through');
  expect(timedOut.calls.length).toBe(1);
});

test('a change is retried when Apple says it was rate limited', async () => {
  let n = 0;
  const fake = fakeAsc(() => (++n < 2 ? { status: 429 } : { status: 201, body: {} }));
  await ascRequest(depsWithAccount(fake), { method: 'POST', path: '/v1/x', body: {} });
  expect(fake.calls.length).toBe(2);
});

test('a read is retried after a dropped connection', async () => {
  let n = 0;
  const fake = fakeAsc(() => {
    if (++n < 3) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    return { status: 200, body: { ok: true } };
  });
  const res = await ascRequest(depsWithAccount(fake), { method: 'GET', path: '/v1/apps' });
  expect(res.body).toEqual({ ok: true });
  expect(fake.calls.length).toBe(3);
});

test('a path parameter cannot climb out of its place', async () => {
  const fake = fakeAsc(() => ({ status: 200, body: {} }));
  for (const id of ['..', '.']) {
    await expect(ascRequest(depsWithAccount(fake), { method: 'GET', path: '/v1/apps/{id}', pathParams: { id } })).rejects.toThrow('is not a valid id');
  }
  expect(fake.calls.length).toBe(0);
});
