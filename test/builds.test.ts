import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearTokens } from '../src/core/jwt.js';
import { buildTools } from '../src/jobs/builds.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir } from './helpers/deps.js';
import { res, specFake, type SpecHandler } from './helpers/spec-fake.js';

const byName = (n: string) => buildTools.find((t) => t.name === n)!;
const app = res('apps', '123', { name: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB' });
const PUBLIC = [{ address: '17.253.144.10', family: 4 as const }];
let ipa: string;
let uploads: number;

const handlers = (over: Record<string, SpecHandler> = {}): Record<string, SpecHandler> => ({
  apps_get_collection: () => ({ data: [app] }),
  build_uploads_create_instance: () => ({ data: res('buildUploads', 'bu1', { state: { state: 'AWAITING_UPLOAD' } }) }),
  build_upload_files_create_instance: (r) => ({
    data: res('buildUploadFiles', 'buf1', {
      uploadOperations: [
        { method: 'PUT', url: 'https://northamerica-1.object-storage.apple.com/a', offset: 0, length: 6, requestHeaders: [] },
        { method: 'PUT', url: 'https://northamerica-1.object-storage.apple.com/b', offset: 6, length: r.body.data.attributes.fileSize - 6, requestHeaders: [] },
      ],
    }),
  }),
  build_upload_files_update_instance: () => ({ data: res('buildUploadFiles', 'buf1', { assetDeliveryState: { state: 'UPLOAD_COMPLETE' } }) }),
  build_uploads_get_instance: () => ({ data: res('buildUploads', 'bu1', { state: { state: 'PROCESSING' } }) }),
  ...over,
});
const c = (fake: ReturnType<typeof specFake>) =>
  ctxWith(fake, { dnsLookup: async () => PUBLIC, uploadPart: async () => { uploads++; return { status: 200 }; } });

beforeEach(() => {
  clearTokens();
  uploads = 0;
  ipa = join(tempDir(), 'Lettra.ipa');
  writeFileSync(ipa, 'not really an ipa');
});

test('build_upload previews, then uploads in parts and commits with a checksum', async () => {
  const fake = specFake(handlers());
  const ctx = c(fake);
  const args = { app: 'com.example.lettra', ipaPath: ipa, version: '1.1', buildNumber: '42' };
  const p = text(await byName('build_upload').run(args, ctx));
  expect(p.preview).toEqual({ uploads: 'Lettra.ipa', sizeBytes: 17, to: 'Lettra (com.example.lettra)', version: '1.1', buildNumber: '42', platform: 'IOS' });
  expect(fake.ops).toEqual(['apps_get_collection']);
  const r = text(await byName('build_upload').run({ ...args, confirm: p.confirm }, ctx));
  expect(fake.problems).toEqual([]);
  expect(uploads).toBe(2);
  expect(fake.bodies['build_uploads_create_instance']![0].data).toMatchObject({
    attributes: { cfBundleShortVersionString: '1.1', cfBundleVersion: '42', platform: 'IOS' },
    relationships: { app: { data: { type: 'apps', id: '123' } } },
  });
  expect(fake.bodies['build_upload_files_create_instance']![0].data.attributes).toEqual({
    assetType: 'ASSET', fileName: 'Lettra.ipa', fileSize: 17, uti: 'com.apple.ipa',
  });
  const commit = fake.bodies['build_upload_files_update_instance']![0].data.attributes;
  expect(commit.uploaded).toBe(true);
  expect(commit.sourceFileChecksums.file).toMatchObject({ algorithm: 'MD5' });
  expect(r).toMatchObject({ uploaded: 'Lettra.ipa', buildUploadId: 'bu1', state: 'PROCESSING' });
});
test('build_upload needs the version and build number when it cannot read them from the file', async () => {
  const r = await byName('build_upload').run({ app: 'com.example.lettra', ipaPath: ipa }, c(specFake(handlers())));
  expect(r.isError).toBe(true);
  expect(raw(r)).toBe('I could not read the version and build number from Lettra.ipa. Pass version and buildNumber.');
});
test('build_upload refuses a file that is not an .ipa or .pkg', async () => {
  const txt = join(tempDir(), 'notes.txt');
  writeFileSync(txt, 'x');
  const r = await byName('build_upload').run({ app: 'com.example.lettra', ipaPath: txt, version: '1', buildNumber: '1' }, c(specFake(handlers())));
  expect(raw(r)).toBe('notes.txt is not an .ipa or .pkg file.');
});
test('build_status lists recent builds, newest first', async () => {
  const fake = specFake({
    apps_get_collection: () => ({ data: [app] }),
    builds_get_collection: (r) => {
      expect(r.query.get('filter[app]')).toBe('123');
      expect(r.query.get('sort')).toBe('-uploadedDate');
      return {
        data: [
          res('builds', 'b2', { version: '42', processingState: 'PROCESSING', uploadedDate: '2026-12-02T10:00:00Z', expired: false },
            { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p1' } } }),
          res('builds', 'b1', { version: '41', processingState: 'VALID', uploadedDate: '2026-12-01T10:00:00Z', expired: false, usesNonExemptEncryption: false },
            { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p1' } } }),
        ],
        included: [res('preReleaseVersions', 'p1', { version: '1.1', platform: 'IOS' })],
      };
    },
  });
  const r = text(await byName('build_status').run({ app: 'com.example.lettra' }, ctxWith(fake)));
  expect(fake.problems).toEqual([]);
  expect(r.builds).toEqual([
    { id: 'b2', version: '1.1', buildNumber: '42', state: 'PROCESSING', uploaded: '2026-12-02T10:00:00Z', expired: false, exportCompliance: 'not answered' },
    { id: 'b1', version: '1.1', buildNumber: '41', state: 'VALID', uploaded: '2026-12-01T10:00:00Z', expired: false, exportCompliance: 'answered: no non-exempt encryption' },
  ]);
});
test('build_status can wait until the newest build has finished processing', async () => {
  let polls = 0;
  const fake = specFake({
    apps_get_collection: () => ({ data: [app] }),
    builds_get_collection: () => ({
      data: [res('builds', 'b2', { version: '42', processingState: ++polls < 3 ? 'PROCESSING' : 'VALID', uploadedDate: 'd', expired: false })],
    }),
  });
  const r = text(await byName('build_status').run({ app: 'com.example.lettra', waitMinutes: 5 }, ctxWith(fake)));
  expect(polls).toBe(3);
  expect(r.builds[0].state).toBe('VALID');
});
