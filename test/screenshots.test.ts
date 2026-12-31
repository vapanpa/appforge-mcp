import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { clearTokens } from '../src/core/jwt.js';
import { displayTypeForSize, screenshotTools } from '../src/jobs/screenshots.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir } from './helpers/deps.js';
import { res, specFake, type SpecHandler } from './helpers/spec-fake.js';

const byName = (n: string) => screenshotTools.find((t) => t.name === n)!;
const app = res('apps', '123', { name: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB' });
const PUBLIC = [{ address: '17.253.144.10', family: 4 as const }];

async function png(dir: string, name: string, w: number, h: number) {
  await sharp({ create: { width: w, height: h, channels: 3, background: '#336699' } }).png().toFile(join(dir, name));
}

let dir: string;
let uploads: number;
let existing: any[];
let created: any[];
let deleted: string[];

function handlers(over: Record<string, SpecHandler> = {}): Record<string, SpecHandler> {
  return {
    apps_get_collection: () => ({ data: [app] }),
    apps_app_store_versions_get_to_many_related: () => ({
      data: [res('appStoreVersions', 'v2', { versionString: '1.1', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' })],
    }),
    app_store_versions_app_store_version_localizations_get_to_many_related: () => ({
      data: [res('appStoreVersionLocalizations', 'loc-gb', { locale: 'en-GB' })],
    }),
    app_store_version_localizations_app_screenshot_sets_get_to_many_related: () => ({
      data: existing.length ? [res('appScreenshotSets', 'set-old', { screenshotDisplayType: 'APP_IPHONE_67' })] : [],
    }),
    app_screenshot_sets_app_screenshots_get_to_many_related: () => ({ data: existing }),
    app_screenshot_sets_create_instance: (r) => ({
      data: res('appScreenshotSets', 'set-new', { screenshotDisplayType: r.body.data.attributes.screenshotDisplayType }),
    }),
    app_screenshots_create_instance: (r) => {
      const id = `shot-${created.length + 1}`;
      created.push(r.body.data);
      return {
        data: res('appScreenshots', id, {
          fileName: r.body.data.attributes.fileName,
          uploadOperations: [
            { method: 'PUT', url: `https://store.apple.com/${id}`, offset: 0, length: r.body.data.attributes.fileSize, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }] },
          ],
        }),
      };
    },
    app_screenshots_update_instance: (r) => ({ data: res('appScreenshots', r.pathParams.id!, { assetDeliveryState: { state: 'UPLOAD_COMPLETE' } }) }),
    app_screenshots_get_instance: (r) => ({ data: res('appScreenshots', r.pathParams.id!, { assetDeliveryState: { state: 'COMPLETE' } }) }),
    app_screenshots_delete_instance: (r) => { deleted.push(r.pathParams.id!); return undefined; },
    ...over,
  };
}
const run = (fake: ReturnType<typeof specFake>, args: Record<string, unknown>) =>
  byName('screenshots_upload').run(
    { app: 'com.example.lettra', dir, ...args },
    ctxWith(fake, { dnsLookup: async () => PUBLIC, uploadPart: async () => { uploads++; return { status: 200 }; } }),
  );

beforeEach(() => {
  clearTokens();
  dir = join(tempDir(), 'shots');
  mkdirSync(dir);
  uploads = 0;
  existing = [];
  created = [];
  deleted = [];
});

test('works out the device type from the image size, either way up', () => {
  expect(displayTypeForSize(1290, 2796)).toBe('APP_IPHONE_67');
  expect(displayTypeForSize(2796, 1290)).toBe('APP_IPHONE_67');
  expect(displayTypeForSize(1320, 2868)).toBe('APP_IPHONE_67');
  expect(displayTypeForSize(1284, 2778)).toBe('APP_IPHONE_65');
  expect(displayTypeForSize(1179, 2556)).toBe('APP_IPHONE_61');
  expect(displayTypeForSize(1242, 2208)).toBe('APP_IPHONE_55');
  expect(displayTypeForSize(2048, 2732)).toBe('APP_IPAD_PRO_3GEN_129');
  expect(displayTypeForSize(2064, 2752)).toBe('APP_IPAD_PRO_3GEN_129');
  expect(displayTypeForSize(1668, 2388)).toBe('APP_IPAD_PRO_3GEN_11');
  expect(displayTypeForSize(123, 456)).toBeUndefined();
});

test('uploads a folder: creates the set, sends each file, commits with its checksum, and verifies', async () => {
  await png(dir, '02-game.png', 1290, 2796);
  await png(dir, '01-home.png', 1290, 2796);
  const fake = specFake(handlers());
  const r = text(await run(fake, {}));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({
    app: 'Lettra',
    version: '1.1',
    locale: 'en-GB',
    uploaded: [
      { file: '01-home.png', displayType: 'APP_IPHONE_67', state: 'COMPLETE' },
      { file: '02-game.png', displayType: 'APP_IPHONE_67', state: 'COMPLETE' },
    ],
    removed: [],
  });
  expect(uploads).toBe(2);
  expect(created.map((c) => c.attributes.fileName)).toEqual(['01-home.png', '02-game.png']);
  expect(created[0].relationships.appScreenshotSet.data).toEqual({ type: 'appScreenshotSets', id: 'set-new' });
  const commit = fake.bodies['app_screenshots_update_instance']![0];
  expect(commit.data.attributes.uploaded).toBe(true);
  expect(commit.data.attributes.sourceFileChecksum).toMatch(/^[0-9a-f]{32}$/);
});

test('adds to an existing set by default and replaces it only when asked', async () => {
  await png(dir, 'a.png', 1290, 2796);
  existing = [res('appScreenshots', 'old-1', { fileName: 'old.png' })];
  let fake = specFake(handlers());
  let r = text(await run(fake, {}));
  expect(fake.problems).toEqual([]);
  expect(deleted).toEqual([]);
  expect(created[0].relationships.appScreenshotSet.data.id).toBe('set-old');
  expect(r.removed).toEqual([]);

  fake = specFake(handlers());
  r = text(await run(fake, { replace: true }));
  expect(deleted).toEqual(['old-1']);
  expect(r.removed).toEqual([{ file: 'old.png', displayType: 'APP_IPHONE_67' }]);
});

test('stops before changing anything when a size is unknown or a set would be over 10', async () => {
  await png(dir, 'odd.png', 500, 500);
  let fake = specFake(handlers());
  let r = await run(fake, {});
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('odd.png is 500 x 500, which is not a screenshot size I recognise. Pass displayType to say which device it is for.');
  expect(created).toEqual([]);

  dir = join(tempDir(), 'many');
  mkdirSync(dir);
  for (let i = 0; i < 11; i++) await png(dir, `s${String(i).padStart(2, '0')}.png`, 1290, 2796);
  fake = specFake(handlers());
  r = await run(fake, {});
  expect(raw(r)).toContain('APP_IPHONE_67 would have 11 screenshots, and Apple allows 10.');
  expect(created).toEqual([]);
});

test('displayType overrides the guess', async () => {
  await png(dir, 'odd.png', 500, 500);
  const fake = specFake(handlers());
  const r = text(await run(fake, { displayType: 'APP_IPHONE_65' }));
  expect(r.uploaded[0].displayType).toBe('APP_IPHONE_65');
});

test('says so when there is no version open for editing, or the folder has no images', async () => {
  await png(dir, 'a.png', 1290, 2796);
  const fake = specFake(handlers({
    apps_app_store_versions_get_to_many_related: () => ({
      data: [res('appStoreVersions', 'v1', { versionString: '1.0', appVersionState: 'READY_FOR_DISTRIBUTION', platform: 'IOS' })],
    }),
  }));
  expect(raw(await run(fake, {}))).toBe(
    'Lettra has no version open for editing. Create the next version first (release_prepare does this).',
  );
  dir = tempDir();
  expect(raw(await run(specFake(handlers()), {}))).toContain('has no .png or .jpg files');
});

test('a failed asset is reported, not hidden', async () => {
  await png(dir, 'a.png', 1290, 2796);
  const fake = specFake(handlers({
    app_screenshots_get_instance: (r) => ({
      data: res('appScreenshots', r.pathParams.id!, { assetDeliveryState: { state: 'FAILED', errors: [{ code: 'IMAGE_INCORRECT_DIMENSIONS', description: 'Wrong size' }] } }),
    }),
  }));
  const r = text(await run(fake, {}));
  expect(r.uploaded[0]).toMatchObject({ file: 'a.png', state: 'FAILED', problem: 'IMAGE_INCORRECT_DIMENSIONS: Wrong size' });
});

test('screenshots_list shows what is uploaded per device type', async () => {
  existing = [res('appScreenshots', 'old-1', { fileName: 'old.png', assetDeliveryState: { state: 'COMPLETE' } })];
  const fake = specFake(handlers());
  const r = text(await byName('screenshots_list').run({ app: 'com.example.lettra' }, ctxWith(fake)));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({
    app: 'Lettra',
    version: '1.1',
    locales: [{ locale: 'en-GB', sets: [{ displayType: 'APP_IPHONE_67', count: 1, files: ['old.png'] }] }],
  });
});

test('a version that is not open for editing is refused before anything is touched', async () => {
  await png(dir, '1.png', 1290, 2796);
  const fake = specFake(handlers({
    apps_app_store_versions_get_to_many_related: () => ({
      data: [res('appStoreVersions', 'v1', { versionString: '1.0', appVersionState: 'READY_FOR_DISTRIBUTION', platform: 'IOS' })],
    }),
  }));
  expect(raw(await run(fake, { version: '1.0' }))).toBe('Lettra 1.0 is ready for distribution, so its screenshots cannot be changed. Screenshots go on the version open for editing.');
  expect(fake.calls.every((c) => c.method === 'GET')).toBe(true);
});

test('when an upload fails midway, the report says what was removed and sent, and the unfinished one is cleaned up', async () => {
  await png(dir, '1.png', 1290, 2796);
  await png(dir, '2.png', 1290, 2796);
  existing = [res('appScreenshots', 'old-1', { fileName: 'old.png' })];
  const fake = specFake(handlers());
  let sent = 0;
  const result = await byName('screenshots_upload').run(
    { app: 'com.example.lettra', dir, replace: true },
    ctxWith(fake, { dnsLookup: async () => PUBLIC, uploadPart: async () => (++sent === 2 ? { status: 403 } : { status: 200 }) }),
  );
  expect(fake.problems).toEqual([]);
  expect(result.isError).toBe(true);
  const message = raw(result);
  expect(message).toContain('Stopped at 2.png');
  expect(message).toContain('Removed before that: old.png.');
  expect(message).toContain('Uploaded before that: 1.png.');
  expect(message).toContain('Run it again to send the rest');
  expect(deleted).toEqual(['old-1', 'shot-2']);
});

// --- Custom product pages and product page tests -------------------------------------------

let pageVersionState: string;
let testState: string;

function elsewhere(over: Record<string, SpecHandler> = {}): Record<string, SpecHandler> {
  return handlers({
    apps_app_custom_product_pages_get_to_many_related: () => ({
      data: [res('appCustomProductPages', 'page1', { name: 'Summer', visible: true }), res('appCustomProductPages', 'page2', { name: 'Teachers', visible: true })],
    }),
    app_custom_product_pages_app_custom_product_page_versions_get_to_many_related: () => ({
      data: [res('appCustomProductPageVersions', 'pv1', { version: '1', state: pageVersionState })],
    }),
    app_custom_product_page_versions_app_custom_product_page_localizations_get_to_many_related: () => ({
      data: [res('appCustomProductPageLocalizations', 'ploc-gb', { locale: 'en-GB' })],
    }),
    app_custom_product_page_localizations_app_screenshot_sets_get_to_many_related: () => ({
      data: existing.length ? [res('appScreenshotSets', 'set-old', { screenshotDisplayType: 'APP_IPHONE_67' })] : [],
    }),
    apps_app_store_version_experiments_v2_get_to_many_related: () => ({
      data: [res('appStoreVersionExperiments', 'exp1', { name: 'Icon test', state: testState })],
    }),
    app_store_version_experiments_v2_app_store_version_experiment_treatments_get_to_many_related: () => ({
      data: [res('appStoreVersionExperimentTreatments', 'tr1', { name: 'Bold' })],
    }),
    app_store_version_experiment_treatments_app_store_version_experiment_treatment_localizations_get_to_many_related: () => ({
      data: [res('appStoreVersionExperimentTreatmentLocalizations', 'tloc-gb', { locale: 'en-GB' })],
    }),
    app_store_version_experiment_treatment_localizations_app_screenshot_sets_get_to_many_related: () => ({ data: [] }),
    ...over,
  });
}

beforeEach(() => {
  pageVersionState = 'PREPARE_FOR_SUBMISSION';
  testState = 'PREPARE_FOR_SUBMISSION';
});

test('uploads to a custom product page by name: the new set belongs to the page, not the version', async () => {
  await png(dir, '01.png', 1290, 2796);
  const fake = specFake(elsewhere());
  const r = text(await run(fake, { customPage: 'summer' }));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({ app: 'Lettra', customPage: 'Summer', locale: 'en-GB', uploaded: [{ file: '01.png', state: 'COMPLETE' }] });
  expect(r.version).toBeUndefined();
  expect(fake.bodies['app_screenshot_sets_create_instance']![0].data.relationships).toEqual({
    appCustomProductPageLocalization: { data: { type: 'appCustomProductPageLocalizations', id: 'ploc-gb' } },
  });
  expect(fake.ops).not.toContain('apps_app_store_versions_get_to_many_related');
});

test('a custom product page whose only version is approved is refused before anything is written', async () => {
  await png(dir, '01.png', 1290, 2796);
  pageVersionState = 'APPROVED';
  const fake = specFake(elsewhere());
  expect(raw(await run(fake, { customPage: 'Summer' }))).toBe(
    'The custom product page Summer has no version open for editing: its newest is approved. Create a new version of the page first (asc_call with app_custom_product_page_versions_create_instance).',
  );
  expect(fake.calls.every((c) => c.method === 'GET')).toBe(true);
});

test('an unknown custom product page lists the ones there are', async () => {
  await png(dir, '01.png', 1290, 2796);
  const fake = specFake(elsewhere());
  expect(raw(await run(fake, { customPage: 'Winter' }))).toBe('Lettra has no custom product page called Winter. It has: Summer, Teachers.');
});

test('uploads to a treatment of a product page test', async () => {
  await png(dir, '01.png', 1290, 2796);
  const fake = specFake(elsewhere());
  const r = text(await run(fake, { treatment: 'Bold' }));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({ app: 'Lettra', test: 'Icon test', treatment: 'Bold', locale: 'en-GB', uploaded: [{ file: '01.png' }] });
  expect(fake.bodies['app_screenshot_sets_create_instance']![0].data.relationships).toEqual({
    appStoreVersionExperimentTreatmentLocalization: { data: { type: 'appStoreVersionExperimentTreatmentLocalizations', id: 'tloc-gb' } },
  });
});

test('a treatment of a test that has started is refused', async () => {
  await png(dir, '01.png', 1290, 2796);
  testState = 'APPROVED';
  const fake = specFake(elsewhere());
  expect(raw(await run(fake, { treatment: 'Bold' }))).toBe(
    'The test Icon test is approved, so the screenshots of its treatment Bold cannot be changed.',
  );
  expect(fake.calls.every((c) => c.method === 'GET')).toBe(true);
});

test('a language the page does not have yet says how to add it, and only one place can be named', async () => {
  await png(dir, '01.png', 1290, 2796);
  const fake = specFake(elsewhere());
  expect(raw(await run(fake, { customPage: 'Summer', locale: 'fr-FR' }))).toBe(
    'The custom product page Summer has no fr-FR listing yet. Add it with asc_call and app_custom_product_page_localizations_create_instance.',
  );
  expect(raw(await run(fake, { customPage: 'Summer', treatment: 'Bold' }))).toBe('Name one place: a version, a custom product page or a treatment.');
});

test('screenshots_list shows a custom product page whatever state it is in', async () => {
  pageVersionState = 'APPROVED';
  existing = [res('appScreenshots', 'old-1', { fileName: 'old.png', assetDeliveryState: { state: 'COMPLETE' } })];
  const fake = specFake(elsewhere());
  const r = text(await byName('screenshots_list').run({ app: 'com.example.lettra', customPage: 'Summer' }, ctxWith(fake)));
  expect(fake.problems).toEqual([]);
  expect(r).toEqual({
    app: 'Lettra',
    customPage: 'Summer',
    state: 'APPROVED',
    locales: [{ locale: 'en-GB', sets: [{ displayType: 'APP_IPHONE_67', count: 1, files: ['old.png'] }] }],
  });
});

test('screenshots_list shows a named version even when it is live', async () => {
  existing = [res('appScreenshots', 'old-1', { fileName: 'old.png' })];
  const fake = specFake(handlers({
    apps_app_store_versions_get_to_many_related: () => ({
      data: [res('appStoreVersions', 'v1', { versionString: '1.0', appVersionState: 'READY_FOR_DISTRIBUTION', platform: 'IOS' })],
    }),
  }));
  const r = text(await byName('screenshots_list').run({ app: 'com.example.lettra', version: '1.0' }, ctxWith(fake)));
  expect(r).toMatchObject({ version: '1.0', state: 'READY_FOR_DISTRIBUTION', locales: [{ locale: 'en-GB' }] });
});

test('the newest version of a custom product page is the one shown, whatever order Apple lists them in', async () => {
  const fake = specFake(elsewhere({
    app_custom_product_pages_app_custom_product_page_versions_get_to_many_related: () => ({
      data: [
        res('appCustomProductPageVersions', 'pv3', { version: '3', state: 'APPROVED' }),
        res('appCustomProductPageVersions', 'pv1', { version: '1', state: 'REPLACED_WITH_NEW_VERSION' }),
        res('appCustomProductPageVersions', 'pv2', { version: '2', state: 'REPLACED_WITH_NEW_VERSION' }),
      ],
    }),
  }));
  const r = text(await byName('screenshots_list').run({ app: 'com.example.lettra', customPage: 'Summer' }, ctxWith(fake)));
  expect(r.state).toBe('APPROVED');
});
