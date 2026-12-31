import { clearTokens } from '../src/core/jwt.js';
import { listingTools } from '../src/jobs/listing.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { res } from './helpers/spec-fake.js';
import { defaultWorld, worldFake, type World } from './helpers/world.js';

const tool = (n: string) => listingTools.find((t) => t.name === n)!;
beforeEach(() => clearTokens());
const draft = (w: World) => {
  w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' }));
  w.localizations.v12 = [res('appStoreVersionLocalizations', 'loc12', { locale: 'en-GB', description: 'A daily word game.', keywords: 'word,game', supportUrl: 'https://example.com/support', whatsNew: null })];
};
function setup(tweak: (w: World) => void = draft, env: Record<string, string> = {}) {
  const w = defaultWorld();
  tweak(w);
  const fake = worldFake(w);
  const c = ctxWith(fake);
  Object.assign(c.deps.env, env);
  const run = (name: string, args: Record<string, unknown> = {}) => tool(name).run({ app: 'com.example.lettra', ...args }, c);
  return { w, fake, c, run };
}

test('apps_list shows the apps this key can see', async () => {
  const s = setup();
  expect(text(await tool('apps_list').run({}, s.c))).toEqual({ apps: [{ name: 'Lettra', bundleId: 'com.example.lettra', id: '123', primaryLocale: 'en-GB' }] });
  expect(s.fake.problems).toEqual([]);
});

test('app_overview gathers versions, builds, purchases and submissions in one view', async () => {
  const s = setup((w) => { draft(w); w.iaps = [res('inAppPurchases', 'iap1', { name: 'Hints Pack', productId: 'hints.pack', state: 'APPROVED' })]; });
  const r = text(await s.run('app_overview'));
  expect(s.fake.problems).toEqual([]);
  expect(r).toMatchObject({
    app: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB',
    versions: [{ version: '1.2', state: 'prepare for submission' }, { version: '1.1', state: 'ready for distribution' }],
    builds: [{ buildNumber: '42', version: '1.2', state: 'valid' }, { buildNumber: '41', version: '1.1', state: 'valid' }],
    purchases: [{ kind: 'iap', name: 'Hints Pack', productId: 'hints.pack', state: 'approved' }],
    submissions: [],
  });
});

test('listing_get shows every language of the open version with lengths and limits', async () => {
  const s = setup();
  const r = text(await s.run('listing_get'));
  expect(s.fake.problems).toEqual([]);
  expect(r).toMatchObject({ app: 'Lettra', version: '1.2', state: 'prepare for submission', editable: true });
  expect(r.locales['en-GB']).toMatchObject({
    name: 'Lettra', subtitle: 'Daily word game', privacyPolicyUrl: 'https://example.com/privacy',
    description: 'A daily word game.', keywords: 'word,game', supportUrl: 'https://example.com/support', whatsNew: null,
  });
  expect(r.limits).toMatchObject({ name: 30, subtitle: 30, keywords: 100, description: 4000, whatsNew: 4000, promotionalText: 170 });
  expect(r.missing).toEqual(['en-GB: whatsNew']);
});

test('listing_set writes several fields and languages at once and reports each change', async () => {
  const s = setup();
  const r = text(await s.run('listing_set', {
    locales: {
      'en-GB': { whatsNew: 'New hints.', subtitle: 'Guess the word', keywords: 'word,game' },
      'fr-FR': { description: 'Un jeu de mots.', keywords: 'mot,jeu', supportUrl: 'https://example.com/fr', name: 'Lettra' },
    },
  }));
  expect(s.fake.problems).toEqual([]);
  expect(r.changed).toEqual([
    'en-GB: whatsNew set (10 characters)',
    'en-GB: subtitle changed (14 characters)',
    'fr-FR: language added with description, keywords, supportUrl',
    'fr-FR: name set (6 characters)',
  ]);
  expect(r.unchanged).toEqual(['en-GB: keywords']);
  expect(s.w.localizations.v12![0]!.attributes.whatsNew).toBe('New hints.');
  expect(s.w.localizations.v12![1]!.attributes).toMatchObject({ locale: 'fr-FR', description: 'Un jeu de mots.' });
  expect(s.w.appInfoLocalizations[0]!.attributes.subtitle).toBe('Guess the word');
  expect(s.w.appInfoLocalizations[1]!.attributes).toMatchObject({ locale: 'fr-FR', name: 'Lettra' });
});

test('listing_set writes nothing when any text is over its limit or has markdown', async () => {
  const s = setup();
  const r = await s.run('listing_set', { locales: { 'en-GB': { whatsNew: '**Bold** news', keywords: 'k'.repeat(101), subtitle: 'ok' } } });
  expect(r.isError).toBe(true);
  expect(raw(r)).toBe([
    'Nothing was changed. Fix these first:',
    '- en-GB keywords: 101 characters; the limit is 100. Cut 1.',
    '- en-GB whatsNew: Contains markdown, which Apple shows literally: bold or italic marks.',
  ].join('\n'));
  expect(s.w.appInfoLocalizations[0]!.attributes.subtitle).toBe('Daily word game');
  expect(s.fake.calls.every((c) => c.method === 'GET')).toBe(true);
});

test('listing_set refuses when no version is open for editing, and in read-only mode', async () => {
  const live = setup(() => {});
  expect(raw(await live.run('listing_set', { locales: { 'en-GB': { whatsNew: 'x' } } }))).toBe(
    'Lettra has no version open for editing. Create the next version first (release_prepare does this).',
  );
  const ro = setup(draft, { APPFORGE_READ_ONLY: '1' });
  expect(raw(await ro.run('listing_set', { locales: { 'en-GB': { whatsNew: 'x' } } }))).toContain('Read-only mode is on');
});

test('compliance_set answers the export compliance question on a build', async () => {
  const s = setup();
  const r = text(await s.run('compliance_set', { usesNonExemptEncryption: false }));
  expect(s.fake.problems).toEqual([]);
  expect(r).toEqual({ app: 'Lettra', build: '42', version: '1.2', exportCompliance: 'answered: no non-exempt encryption' });
  expect(s.w.builds[0]!.attributes.usesNonExemptEncryption).toBe(false);
  await s.run('compliance_set', { usesNonExemptEncryption: true, buildNumber: '41' });
  expect(s.w.builds[1]!.attributes.usesNonExemptEncryption).toBe(true);
  expect(raw(await s.run('compliance_set', { usesNonExemptEncryption: true, buildNumber: '7' }))).toBe('Lettra has no build 7 among its recent builds.');
});
