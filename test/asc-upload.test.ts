import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ascUploadTool, fileOperations, uploadPlan } from '../src/api/upload.js';
import { clearTokens } from '../src/core/jwt.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir } from './helpers/deps.js';
import { res, specFake, type SpecHandler } from './helpers/spec-fake.js';

const PUBLIC = [{ address: '17.253.144.10', family: 4 as const }];
const BYTES = Buffer.from('not really a png, but 32 bytes..');

let file: string;
let sent: Buffer[];
let deleted: string[];

/** A resource that hands out one upload operation covering the whole file. */
const reserve = (type: string, id: string) => (r: { body: any }) => ({
  data: res(type, id, {
    fileName: r.body.data.attributes.fileName,
    uploadOperations: [{ method: 'PUT', url: `https://store.apple.com/${id}`, offset: 0, length: r.body.data.attributes.fileSize, requestHeaders: [] }],
  }),
});

const run = (fake: ReturnType<typeof specFake>, args: Record<string, unknown>, status = 200) => {
  const ctx = ctxWith(fake, { dnsLookup: async () => PUBLIC, uploadPart: async (part) => { sent.push(part.body); return { status }; } });
  return { ctx, result: ascUploadTool.run(args, ctx) };
};

beforeEach(() => {
  clearTokens();
  file = join(tempDir(), 'review.png');
  writeFileSync(file, BYTES);
  sent = [];
  deleted = [];
});

test('every operation that takes a file has a commit and a read to follow it with', () => {
  const names = fileOperations();
  expect(names).toContain('app_asset_library_images_create_instance');
  expect(names).toContain('game_center_achievement_images_v2_create_instance');
  expect(names).toContain('in_app_purchase_app_store_review_screenshots_create_instance');
  expect(names).not.toContain('build_upload_files_create_instance');
  for (const name of names) {
    const plan = uploadPlan(name);
    expect(plan.commit.method, name).toBe('PATCH');
    expect(plan.read?.method, name).toBe('GET');
  }
});

test('a review screenshot for a subscription: reserves, sends the bytes, commits with the checksum and reports the state', async () => {
  const handlers: Record<string, SpecHandler> = {
    subscription_app_store_review_screenshots_create_instance: reserve('subscriptionAppStoreReviewScreenshots', 'shot1'),
    subscription_app_store_review_screenshots_update_instance: (r) => ({ data: res('subscriptionAppStoreReviewScreenshots', r.pathParams.id!, {}) }),
    subscription_app_store_review_screenshots_get_instance: (r) => ({
      data: res('subscriptionAppStoreReviewScreenshots', r.pathParams.id!, { assetDeliveryState: { state: 'COMPLETE' } }),
    }),
  };
  const fake = specFake(handlers);
  const { result } = run(fake, {
    operation: 'subscription_app_store_review_screenshots_create_instance',
    file,
    body: { data: { relationships: { subscription: { data: { type: 'subscriptions', id: 'sub1' } } } } },
  });
  const r = text(await result);
  expect(fake.problems).toEqual([]);
  expect(r).toEqual({ uploaded: 'review.png', bytes: 32, type: 'subscriptionAppStoreReviewScreenshots', id: 'shot1', state: 'COMPLETE' });
  expect(Buffer.concat(sent)).toEqual(BYTES);
  const created = fake.bodies['subscription_app_store_review_screenshots_create_instance']![0];
  expect(created.data).toMatchObject({ type: 'subscriptionAppStoreReviewScreenshots', attributes: { fileName: 'review.png', fileSize: 32 } });
  const commit = fake.bodies['subscription_app_store_review_screenshots_update_instance']![0];
  expect(commit.data).toEqual({
    type: 'subscriptionAppStoreReviewScreenshots',
    id: 'shot1',
    attributes: { uploaded: true, sourceFileChecksum: expect.stringMatching(/^[0-9a-f]{32}$/) },
  });
});

test('a file that is not a draft-level upload previews first, and commits without a checksum when Apple takes none', async () => {
  const handlers: Record<string, SpecHandler> = {
    game_center_achievement_images_v2_create_instance: reserve('gameCenterAchievementImages', 'img1'),
    game_center_achievement_images_v2_update_instance: (r) => ({ data: res('gameCenterAchievementImages', r.pathParams.id!, {}) }),
    game_center_achievement_images_v2_get_instance: (r) => ({
      data: res('gameCenterAchievementImages', r.pathParams.id!, { assetDeliveryState: { state: 'COMPLETE' } }),
    }),
  };
  const fake = specFake(handlers);
  const args = {
    operation: 'game_center_achievement_images_v2_create_instance',
    file,
    body: { data: { relationships: { localization: { data: { type: 'gameCenterAchievementLocalizations', id: 'loc1' } } } } },
  };
  const { ctx, result } = run(fake, args);
  const first = text(await result);
  expect(first.needsConfirm).toBe(true);
  expect(first.preview).toMatchObject({ uploads: 'review.png', bytes: 32, to: 'POST /v2/gameCenterAchievementImages' });
  expect(fake.calls).toEqual([]);

  const r = text(await ascUploadTool.run({ ...args, confirm: first.confirm }, ctx));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({ uploaded: 'review.png', id: 'img1', state: 'COMPLETE' });
  expect(fake.bodies['game_center_achievement_images_v2_update_instance']![0].data.attributes).toEqual({ uploaded: true });
});

test('an asset library image reports the state Apple gives it', async () => {
  const handlers: Record<string, SpecHandler> = {
    app_asset_library_images_create_instance: (r) => ({
      data: res('appAssetLibraryImages', 'lib1', {
        state: 'AWAITING_UPLOAD',
        uploadOperations: [{ method: 'PUT', url: 'https://store.apple.com/lib1', offset: 0, length: r.body.data.attributes.fileSize, requestHeaders: [] }],
      }),
    }),
    app_asset_library_images_update_instance: (r) => ({ data: res('appAssetLibraryImages', r.pathParams.id!, { state: 'UPLOAD_COMPLETE' }) }),
    app_asset_library_images_get_instance: (r) => ({
      data: res('appAssetLibraryImages', r.pathParams.id!, { state: 'FAILED', errors: [{ code: 'IMAGE_TOO_SMALL', description: 'Too small' }] }),
    }),
  };
  const fake = specFake(handlers);
  const args = {
    operation: 'app_asset_library_images_create_instance',
    file,
    body: { data: { attributes: { category: 'APP_SCREENSHOTS_AND_PREVIEWS' }, relationships: { assetLibrary: { data: { type: 'appAssetLibraries', id: '123' } } } } },
  };
  const { ctx, result } = run(fake, args);
  const first = text(await result);
  const r = text(await ascUploadTool.run({ ...args, confirm: first.confirm }, ctx));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({ id: 'lib1', state: 'FAILED', problem: 'IMAGE_TOO_SMALL: Too small' });
});

test('when the bytes do not arrive, the reservation is removed and the message says so', async () => {
  const fake = specFake({
    subscription_app_store_review_screenshots_create_instance: reserve('subscriptionAppStoreReviewScreenshots', 'shot1'),
    subscription_app_store_review_screenshots_delete_instance: (r) => { deleted.push(r.pathParams.id!); return undefined; },
  });
  const { result } = run(fake, {
    operation: 'subscription_app_store_review_screenshots_create_instance',
    file,
    body: { data: { relationships: { subscription: { data: { type: 'subscriptions', id: 'sub1' } } } } },
  }, 403);
  const r = await result;
  expect(fake.problems).toEqual([]);
  expect(r.isError).toBe(true);
  expect(raw(r)).toBe('review.png was not uploaded: The upload of part 1 of 1 failed (403). The unfinished upload was removed, so nothing was left behind.');
  expect(deleted).toEqual(['shot1']);
});

test('refuses before sending anything: an operation without a file, a build, a missing file, a missing relationship', async () => {
  const fake = specFake({});
  const attempt = async (args: Record<string, unknown>) => raw(await run(fake, args).result);
  expect(await attempt({ operation: 'apps_update_instance', file })).toContain('apps_update_instance does not take a file.');
  expect(await attempt({ operation: 'build_upload_files_create_instance', file })).toBe('Builds have their own tool: use build_upload.');
  expect(await attempt({ operation: 'app_screenshots_create_instance', file: join(tempDir(), 'none.png'), body: {} })).toContain('There is no file at ');
  expect(await attempt({ operation: 'app_screenshots_create_instance', file })).toBe(
    'app_screenshots_create_instance needs relationships: appScreenshotSet. asc_describe shows the shape.',
  );
  expect(fake.calls).toEqual([]);
});
