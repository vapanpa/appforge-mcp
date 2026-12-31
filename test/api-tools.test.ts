import { ascCallTool } from '../src/api/call.js';
import { ascDescribeTool } from '../src/api/describe.js';
import { ascSearchTool, searchOperations } from '../src/api/search.js';
import { clearTokens } from '../src/core/jwt.js';
import { ctx, ctxWith, raw, text } from './helpers/ctx.js';
import { fakeAsc } from './helpers/fake-asc.js';

beforeEach(() => clearTokens());

test('search ranks by how many words match and can filter', () => {
  const r = searchOperations({ query: 'beta groups create' });
  expect(r[0]).toEqual({
    name: 'beta_groups_create_instance',
    method: 'POST',
    path: '/v1/betaGroups',
    summary: 'Create one of beta groups',
    effect: 'live',
  });
  expect(searchOperations({ query: 'apps', method: 'GET', limit: 3 }).length).toBe(3);
  const drafts = searchOperations({ query: 'review details', effect: 'draft' });
  expect(drafts.length).toBeGreaterThan(0);
  expect(drafts.every((o) => o.effect === 'draft')).toBe(true);
  expect(searchOperations({ query: 'zzzz' })).toEqual([]);
});
test('search matches a path as well as words', () => {
  expect(searchOperations({ query: '/v1/appStoreReviewDetails' }).map((o) => o.name)).toContain(
    'app_store_review_details_create_instance',
  );
});
test('the search tool returns the same list', async () => {
  const r = text(await ascSearchTool.run({ query: 'beta groups create', limit: 1 }, ctx()));
  expect(r).toEqual({
    found: 1,
    operations: [
      { name: 'beta_groups_create_instance', method: 'POST', path: '/v1/betaGroups', summary: 'Create one of beta groups', effect: 'live' },
    ],
  });
});
test('describe gives parameters, effect and the resolved body', async () => {
  const d = text(await ascDescribeTool.run({ operation: 'app_store_review_details_update_instance' }, ctx()));
  expect(d).toMatchObject({
    name: 'app_store_review_details_update_instance',
    method: 'PATCH',
    path: '/v1/appStoreReviewDetails/{id}',
    effect: 'draft',
  });
  expect(d.params).toContainEqual({
    name: 'id',
    in: 'path',
    required: true,
    type: 'string',
    description: expect.any(String),
  });
  expect(d.body.properties.data.properties.attributes.properties.notes).toBeDefined();
});
test('describe and call say what to do about an unknown operation', async () => {
  for (const t of [ascDescribeTool, ascCallTool]) {
    const r = await t.run({ operation: 'nope' }, ctx());
    expect(r.isError).toBe(true);
    expect(raw(r)).toBe('There is no operation called nope. Use asc_search to find the right name.');
  }
});
test('call runs a read straight away', async () => {
  const fake = fakeAsc(() => ({ status: 200, body: { data: [{ id: '1' }] } }));
  const r = text(await ascCallTool.run({ operation: 'apps_get_collection', query: { limit: 1 } }, ctxWith(fake)));
  expect(r).toEqual({ data: [{ id: '1' }] });
  expect(fake.calls[0]!.url).toBe('https://api.appstoreconnect.apple.com/v1/apps?limit=1');
});
test('call refuses unknown query names and missing path parameters before any request', async () => {
  const fake = fakeAsc(() => ({ status: 200 }));
  const c = ctxWith(fake);
  expect(
    raw(await ascCallTool.run({ operation: 'apps_get_collection', query: { 'filter[nope]': 'x' } }, c)),
  ).toContain('filter[nope] is not a query parameter of apps_get_collection');
  expect(raw(await ascCallTool.run({ operation: 'apps_get_instance' }, c))).toContain(
    'missing path parameter: id',
  );
  expect(fake.calls.length).toBe(0);
});
test('call refuses a body on an operation without one, and a missing body where one is needed', async () => {
  const fake = fakeAsc(() => ({ status: 200 }));
  const c = ctxWith(fake);
  expect(raw(await ascCallTool.run({ operation: 'apps_get_collection', body: { a: 1 } }, c))).toBe(
    'apps_get_collection does not take a body.',
  );
  expect(raw(await ascCallTool.run({ operation: 'app_store_review_details_create_instance' }, c))).toBe(
    'app_store_review_details_create_instance needs a body. Use asc_describe to see its shape.',
  );
  expect(fake.calls.length).toBe(0);
});
test('call previews a live write and sends nothing until confirmed', async () => {
  const fake = fakeAsc(() => ({ status: 201, body: { data: { id: '9' } } }));
  const c = ctxWith(fake);
  const args = { operation: 'review_submissions_create_instance', body: { data: { type: 'reviewSubmissions' } } };
  const p = text(await ascCallTool.run(args, c));
  expect(p).toMatchObject({
    needsConfirm: true,
    preview: {
      method: 'POST',
      path: '/v1/reviewSubmissions',
      summary: 'Create one of review submissions',
      body: args.body,
    },
  });
  expect(fake.calls.length).toBe(0);
  await ascCallTool.run({ ...args, confirm: p.confirm }, c);
  expect(fake.calls.length).toBe(1);
});
test('call runs a draft write without a confirm, and every delete needs one', async () => {
  const fake = fakeAsc(() => ({ status: 200, body: { data: { id: '1' } } }));
  const c = ctxWith(fake);
  await ascCallTool.run(
    { operation: 'app_store_review_details_update_instance', pathParams: { id: '1' }, body: { data: { type: 'appStoreReviewDetails', id: '1', attributes: { notes: 'hi' } } } },
    c,
  );
  expect(fake.calls.length).toBe(1);
  const del = text(await ascCallTool.run({ operation: 'app_screenshots_delete_instance', pathParams: { id: '1' } }, c));
  expect(del.needsConfirm).toBe(true);
  expect(fake.calls.length).toBe(1);
});
test('call follows pages and merges data and included', async () => {
  const fake = fakeAsc((req) =>
    req.url.searchParams.get('cursor')
      ? { status: 200, body: { data: [{ id: '2' }], included: [{ id: 'b' }], links: {} } }
      : {
          status: 200,
          body: {
            data: [{ id: '1' }],
            included: [{ id: 'a' }],
            links: { next: 'https://api.appstoreconnect.apple.com/v1/apps?cursor=x' },
          },
        },
  );
  const r = text(await ascCallTool.run({ operation: 'apps_get_collection', pages: 5 }, ctxWith(fake)));
  expect(r.data.map((d: any) => d.id)).toEqual(['1', '2']);
  expect(r.included.map((d: any) => d.id)).toEqual(['a', 'b']);
  expect(r.pagesFetched).toBe(2);
  expect(r.moreAvailable).toBe(false);
});
test('call stops at the page limit and says more is available', async () => {
  const fake = fakeAsc(() => ({
    status: 200,
    body: { data: [{ id: 'x' }], links: { next: 'https://api.appstoreconnect.apple.com/v1/apps?cursor=x' } },
  }));
  const r = text(await ascCallTool.run({ operation: 'apps_get_collection', pages: 2 }, ctxWith(fake)));
  expect(r.pagesFetched).toBe(2);
  expect(r.moreAvailable).toBe(true);
  expect(fake.calls.length).toBe(2);
});
test('call stops when a paging link leaves Apple', async () => {
  const fake = fakeAsc(() => ({
    status: 200,
    body: { data: [], links: { next: 'https://evil.example/v1/apps?cursor=x' } },
  }));
  const r = await ascCallTool.run({ operation: 'apps_get_collection', pages: 3 }, ctxWith(fake));
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('Refusing to follow a paging link');
  expect(fake.calls.length).toBe(1);
});
