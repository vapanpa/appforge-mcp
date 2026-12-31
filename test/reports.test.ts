import { gzipSync } from 'node:zlib';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { clearTokens } from '../src/core/jwt.js';
import { reportTools } from '../src/jobs/reports.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { res, specFake } from './helpers/spec-fake.js';
import { defaultWorld, worldFake } from './helpers/world.js';

const tool = (n: string) => reportTools.find((t) => t.name === n)!;
beforeEach(() => clearTokens());

const SALES = [
  'Provider\tSKU\tTitle\tUnits\tDeveloper Proceeds\tCurrency of Proceeds\tCountry Code\tProduct Type Identifier',
  'APPLE\tL1\tLettra\t3\t0.00\tGBP\tGB\t1F',
  'APPLE\tL1\tLettra\t2\t0.00\tUSD\tUS\t1F',
  'APPLE\thints.pack\tHints Pack\t1\t1.39\tGBP\tGB\tIA1',
  'APPLE\tL1\tLettra\t4\t0.00\tGBP\tGB\t7F',
  'APPLE\tL1\tLettra\t1\t0.00\tUSD\tUS\t3F',
  '',
].join('\n');

function withVendor(c: ReturnType<typeof ctxWith>) {
  const config = loadConfig(c.deps);
  saveConfig(c.deps, { ...config, accounts: config.accounts.map((a) => ({ ...a, vendorNumber: '85000000' })) });
  return c;
}

test('sales_report downloads, unpacks and totals a day of sales', async () => {
  const fake = specFake({
    sales_reports_get_collection: (r) => {
      expect(Object.fromEntries(r.query)).toEqual({
        'filter[vendorNumber]': '85000000', 'filter[reportType]': 'SALES', 'filter[reportSubType]': 'SUMMARY',
        'filter[frequency]': 'DAILY', 'filter[reportDate]': '2026-12-01',
      });
      return { status: 200, body: new Uint8Array(gzipSync(Buffer.from(SALES))), headers: { 'content-type': 'application/a-gzip' } };
    },
  });
  const c = withVendor(ctxWith(fake));
  const r = text(await tool('sales_report').run({ date: '2026-12-01' }, c));
  expect(fake.problems).toEqual([]);
  expect(fake.calls[0]!.url).toContain('/v1/salesReports');
  expect(r).toMatchObject({
    report: 'SALES SUMMARY DAILY 2026-12-01',
    rows: 5,
    totals: {
      downloads: 5,
      redownloads: 1,
      updates: 4,
      inAppPurchases: 1,
      proceeds: { GBP: 1.39, USD: 0 },
      byTitle: [
        { title: 'Lettra', kind: 'downloads', units: 5 },
        { title: 'Lettra', kind: 'updates', units: 4 },
        { title: 'Hints Pack', kind: 'in-app purchases', units: 1 },
        { title: 'Lettra', kind: 'redownloads', units: 1 },
      ],
    },
  });
  expect(r.totals.units).toBeUndefined();
  expect(r.table[0]).toMatchObject({ Title: 'Lettra', Units: '3', 'Country Code': 'GB' });
});

test('sales_report needs a vendor number, and explains an empty day', async () => {
  const empty = specFake({ sales_reports_get_collection: () => ({ status: 404, body: { errors: [{ status: '404', code: 'NOT_FOUND', title: 'There were no sales for the date specified.' }] } }) });
  expect(raw(await tool('sales_report').run({ date: '2026-12-01' }, ctxWith(empty)))).toBe(
    'Reports need your vendor number (App Store Connect > Payments and Financial Reports, top left). Pass vendorNumber, or save it with accounts_add.',
  );
  const r = text(await tool('sales_report').run({ date: '2026-12-01', vendorNumber: '85000000' }, ctxWith(empty)));
  expect(r).toEqual({ report: 'SALES SUMMARY DAILY 2026-12-01', rows: 0, note: 'Apple has no report for that date: either there were no sales, or it is not ready yet (daily reports appear the next day, Pacific time). Apple said: "There were no sales for the date specified."' });
});

test('finance_report downloads and parses a month for a region', async () => {
  const tsv = 'Start Date\tEnd Date\tQuantity\tPartner Share\tPartner Share Currency\tTitle\n11/01/2026\t11/28/2026\t4\t0.97\tGBP\tHints Pack\nTotal_Rows\t1\n';
  const fake = specFake({
    finance_reports_get_collection: (r) => {
      expect(Object.fromEntries(r.query)).toEqual({ 'filter[vendorNumber]': '85000000', 'filter[reportType]': 'FINANCIAL', 'filter[regionCode]': 'ZZ', 'filter[reportDate]': '2026-11' });
      return { status: 200, body: new Uint8Array(gzipSync(Buffer.from(tsv))) };
    },
  });
  const r = text(await tool('finance_report').run({ month: '2026-11' }, withVendor(ctxWith(fake))));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({ report: 'FINANCIAL ZZ 2026-11', rows: 1 });
  expect(r.table).toEqual([{ 'Start Date': '11/01/2026', 'End Date': '11/28/2026', Quantity: '4', 'Partner Share': '0.97', 'Partner Share Currency': 'GBP', Title: 'Hints Pack' }]);
});

test('customer_reviews_list shows recent reviews, unanswered first', async () => {
  const w = defaultWorld();
  w.customerReviews = [
    res('customerReviews', 'r1', { rating: 5, title: 'Love it', body: 'Great game', reviewerNickname: 'ann', createdDate: '2026-12-01T10:00:00Z', territory: 'GBR' }, { response: { data: { type: 'customerReviewResponses', id: 'resp1' } } }),
    res('customerReviews', 'r2', { rating: 2, title: 'Crashes', body: 'It crashes on launch', reviewerNickname: 'bob', createdDate: '2026-11-30T10:00:00Z', territory: 'USA' }, { response: { data: null } }),
  ];
  w.reviewResponses.r1 = res('customerReviewResponses', 'resp1', { responseBody: 'Thanks!', state: 'PUBLISHED' });
  const fake = worldFake(w);
  const r = text(await tool('customer_reviews_list').run({ app: 'com.example.lettra' }, ctxWith(fake)));
  expect(fake.problems).toEqual([]);
  expect(r.reviews).toEqual([
    { id: 'r2', rating: 2, title: 'Crashes', body: 'It crashes on launch', by: 'bob', date: '2026-11-30T10:00:00Z', territory: 'USA', answered: false },
    { id: 'r1', rating: 5, title: 'Love it', body: 'Great game', by: 'ann', date: '2026-12-01T10:00:00Z', territory: 'GBR', answered: true, reply: 'Thanks!' },
  ]);
  expect(r.unanswered).toBe(1);
});

test('customer_review_reply previews the public reply, then posts it', async () => {
  const w = defaultWorld();
  w.customerReviews = [res('customerReviews', 'r2', { rating: 2, title: 'Crashes', body: 'It crashes on launch', reviewerNickname: 'bob' }, { response: { data: null } })];
  const fake = worldFake(w);
  const c = ctxWith(fake);
  const args = { reviewId: 'r2', text: 'Sorry about that. Version 1.2 fixes the crash.' };
  const p = text(await tool('customer_review_reply').run(args, c));
  expect(p.preview).toEqual({
    repliesTo: { rating: 2, title: 'Crashes', body: 'It crashes on launch', by: 'bob' },
    reply: 'Sorry about that. Version 1.2 fixes the crash.',
    note: 'The reply is public on the App Store, and the reviewer is notified.',
  });
  expect(w.reviewResponses.r2).toBeUndefined();
  const r = text(await tool('customer_review_reply').run({ ...args, confirm: p.confirm }, c));
  expect(fake.problems).toEqual([]);
  expect(r).toEqual({ replied: 'r2', state: 'pending publish' });
  expect(w.reviewResponses.r2!.attributes.responseBody).toBe(args.text);
  expect(raw(await tool('customer_review_reply').run({ reviewId: 'r2', text: '**Sorry**' }, c))).toContain('Contains markdown');
});
