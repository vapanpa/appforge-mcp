import { ConfirmStore, DRAFT_OPERATIONS, effectOfOperation, isReadOnly } from '../src/core/policy.js';

test('effect of an operation', () => {
  expect(effectOfOperation({ name: 'apps_get_collection', method: 'GET' })).toBe('read');
  expect(effectOfOperation({ name: 'app_store_review_details_update_instance', method: 'PATCH' })).toBe('draft');
  expect(effectOfOperation({ name: 'subscription_app_store_review_screenshots_create_instance', method: 'POST' })).toBe('draft');
  expect(effectOfOperation({ name: 'in_app_purchase_images_create_instance', method: 'POST' })).toBe('live');
  expect(effectOfOperation({ name: 'app_screenshots_delete_instance', method: 'DELETE' })).toBe('live');
  expect(effectOfOperation({ name: 'review_submissions_create_instance', method: 'POST' })).toBe('live');
  expect(effectOfOperation({ name: 'something_new_update_instance', method: 'PATCH' })).toBe('live');
});
test('no delete is on the draft list', () => {
  expect([...DRAFT_OPERATIONS].filter((n) => n.includes('delete'))).toEqual([]);
});
test('read-only mode is on for 1 or true only', () => {
  expect(isReadOnly({ APPFORGE_READ_ONLY: '1' })).toBe(true);
  expect(isReadOnly({ APPFORGE_READ_ONLY: 'true' })).toBe(true);
  expect(isReadOnly({ APPFORGE_READ_ONLY: '0' })).toBe(false);
  expect(isReadOnly({})).toBe(false);
});
test('a confirm works once, for the same tool and arguments, for 10 minutes', () => {
  let now = 0;
  const store = new ConfirmStore(() => now);
  const { confirm, expiresAt } = store.issue('t', { b: 2, a: { y: 1, x: 2 } });
  expect(expiresAt).toBe(new Date(600_000).toISOString());
  expect(() => store.redeem('other', { a: { x: 2, y: 1 }, b: 2 }, confirm)).toThrow(
    expect.objectContaining({ code: 'mismatch' }),
  );
  expect(() => store.redeem('t', { a: { x: 2, y: 1 }, b: 3 }, confirm)).toThrow(
    expect.objectContaining({ code: 'mismatch' }),
  );
  store.redeem('t', { a: { x: 2, y: 1 }, b: 2, confirm }, confirm); // key order and confirm itself are ignored
  expect(() => store.redeem('t', { a: { x: 2, y: 1 }, b: 2 }, confirm)).toThrow(
    expect.objectContaining({ code: 'unknown' }),
  );
  const late = store.issue('t', {});
  now = 600_001;
  expect(() => store.redeem('t', {}, late.confirm)).toThrow(expect.objectContaining({ code: 'expired' }));
});

test('the read-only switch fails closed: anything but an explicit "off" turns it on', () => {
  for (const on of ['TRUE', 'True', 'yes', 'on', ' 1 ', 'enabled']) expect(isReadOnly({ APPFORGE_READ_ONLY: on })).toBe(true);
  for (const off of ['', '  ', '0', 'false', 'FALSE', 'no', 'off']) expect(isReadOnly({ APPFORGE_READ_ONLY: off })).toBe(false);
  expect(isReadOnly({})).toBe(false);
});
