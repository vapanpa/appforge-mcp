import { clearTokens } from '../src/core/jwt.js';
import { findApp, findVersion } from '../src/jobs/lookup.js';
import { sameVersion, versionForms } from '../src/jobs/lookup.js';
import { depsWithAccount } from './helpers/fake-asc.js';
import { res, specFake } from './helpers/spec-fake.js';

beforeEach(() => clearTokens());
const app = res('apps', '123', { name: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB', sku: 'L1' });

test('finds an app by bundle id, by numeric id and by name', async () => {
  const fake = specFake({
    apps_get_collection: (r) => ({
      data: r.query.get('filter[bundleId]') === 'com.example.lettra' || r.query.get('filter[name]') === 'Lettra' ? [app] : [],
    }),
    apps_get_instance: () => ({ data: app }),
  });
  const deps = depsWithAccount(fake);
  const want = { id: '123', name: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB' };
  expect(await findApp(deps, 'com.example.lettra')).toEqual(want);
  expect(await findApp(deps, '123')).toEqual(want);
  expect(await findApp(deps, 'Lettra')).toEqual(want);
  expect(fake.problems).toEqual([]);
});
test('a bundle id filter that returns near matches picks the exact one', async () => {
  const other = res('apps', '9', { name: 'Lettra Pro', bundleId: 'com.example.lettra.pro', primaryLocale: 'en-GB' });
  const fake = specFake({ apps_get_collection: () => ({ data: [other, app] }) });
  expect((await findApp(depsWithAccount(fake), 'com.example.lettra')).id).toBe('123');
});
test('no match and several matches are explained', async () => {
  const none = specFake({ apps_get_collection: () => ({ data: [] }) });
  await expect(findApp(depsWithAccount(none), 'Nope')).rejects.toThrow(
    'No app matches "Nope". apps_list shows the apps this key can see.',
  );
  const two = specFake({
    apps_get_collection: () => ({ data: [app, res('apps', '9', { name: 'Lettra', bundleId: 'com.other.lettra' })] }),
  });
  await expect(findApp(depsWithAccount(two), 'Lettra')).rejects.toThrow(
    'More than one app matches "Lettra": com.example.lettra, com.other.lettra. Use the bundle ID.',
  );
});
test('sameVersion treats 1.0 and 1.0.0 as the same version', () => {
  expect(sameVersion('1.0', '1.0.0')).toBe(true);
  expect(sameVersion('1', '1.0.0')).toBe(true);
  expect(sameVersion('1.2', '1.2')).toBe(true);
  expect(sameVersion('1.0', '1.0.1')).toBe(false);
  expect(sameVersion('1.2', '1.20')).toBe(false);
  expect(sameVersion('1.2', '')).toBe(false);
  expect(versionForms('1.0')).toEqual(['1.0', '1', '1.0.0']);
  expect(versionForms('1.2.0')).toEqual(['1.2.0', '1.2']);
});

test('findVersion returns the version open for editing', async () => {
  const fake = specFake({
    apps_app_store_versions_get_to_many_related: (r) => {
      expect(r.query.get('filter[platform]')).toBe('IOS');
      return {
        data: [
          res('appStoreVersions', 'v2', { versionString: '1.1', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' }),
          res('appStoreVersions', 'v1', { versionString: '1.0', appVersionState: 'READY_FOR_DISTRIBUTION', platform: 'IOS' }),
        ],
      };
    },
  });
  const deps = depsWithAccount(fake);
  expect(await findVersion(deps, '123', { editable: true })).toMatchObject({ id: 'v2', versionString: '1.1', state: 'PREPARE_FOR_SUBMISSION' });
  expect(await findVersion(deps, '123', { versionString: '1.0' })).toMatchObject({ id: 'v1', state: 'READY_FOR_DISTRIBUTION' });
  expect(await findVersion(deps, '123', { versionString: '3.0' })).toBeUndefined();
  expect(fake.problems).toEqual([]);
});

test('recentBuilds asks for builds in every processing state, so one still processing is not missed', async () => {
  const fake = specFake({ builds_get_collection: () => ({ data: [] }) });
  const { recentBuilds } = await import('../src/jobs/lookup.js');
  await recentBuilds(depsWithAccount(fake), '123');
  expect(fake.problems).toEqual([]);
  expect(decodeURIComponent(fake.calls[0]!.url)).toContain('filter[processingState]=PROCESSING,FAILED,INVALID,VALID');
});
