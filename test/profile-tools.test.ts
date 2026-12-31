import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/core/config.js';
import { clearTokens } from '../src/core/jwt.js';
import { profileTools } from '../src/jobs/profile.js';
import { loadProfile } from '../src/profile/load.js';
import { getContact } from '../src/profile/private.js';
import { isConfirmed } from '../src/profile/schema.js';
import { ctx, ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir } from './helpers/deps.js';
import { FULL_AGE_RATING, fullProfile, projectWith } from './helpers/profile.js';
import { res, specFake } from './helpers/spec-fake.js';

const byName = (n: string) => profileTools.find((t) => t.name === n)!;
beforeEach(() => clearTokens());

function expoProject(): string {
  const dir = join(tempDir(), 'lettra');
  mkdirSync(dir);
  writeFileSync(join(dir, 'app.json'), JSON.stringify({ expo: { name: 'Lettra', version: '1.2.0', ios: { bundleIdentifier: 'com.example.lettra', config: { usesNonExemptEncryption: false } } } }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { 'posthog-react-native': '4', '@anthropic-ai/sdk': '1' } }));
  return dir;
}
const ascHandlers = () => ({
  apps_get_collection: () => ({ data: [res('apps', '123', { name: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB', contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' })] }),
  apps_app_infos_get_to_many_related: () => ({ data: [res('appInfos', 'info1', { state: 'PREPARE_FOR_SUBMISSION' })] }),
  app_infos_age_rating_declaration_get_to_one_related: () => ({ data: res('ageRatingDeclarations', 'age1', { ...FULL_AGE_RATING, kidsAgeBand: null, profanityOrCrudeHumor: 'INFREQUENT_OR_MILD' }) }),
  apps_app_store_versions_get_to_many_related: () => ({ data: [res('appStoreVersions', 'v1', { versionString: '1.1', appVersionState: 'READY_FOR_DISTRIBUTION', platform: 'IOS' })] }),
  app_store_versions_app_store_review_detail_get_to_one_related: () => ({
    data: res('appStoreReviewDetails', 'rd1', { contactFirstName: 'Vee', contactLastName: 'Tester', contactPhone: '+44 20 7946 0000', contactEmail: 'review@example.com', demoAccountRequired: false, demoAccountPassword: 'never-saved' }),
  }),
});

test('profile_init drafts the profile from the project alone when no key is set up', async () => {
  const dir = expoProject();
  const r = text(await byName('profile_init').run({ projectDir: dir }, ctx()));
  expect(r.wrote).toBe(join(dir, 'appforge.json'));
  expect(r.appStoreConnect).toMatch(/^not checked: /);
  const p = loadProfile(dir);
  expect(p).toMatchObject({
    bundleId: 'com.example.lettra', name: 'Lettra',
    encryption: { usesNonExemptEncryption: false },
    aiServices: [{ name: 'Anthropic (Claude)', package: '@anthropic-ai/sdk', dataSent: '', dataTypes: ['Other User Content'] }],
    services: [{ name: 'PostHog', package: 'posthog-react-native', purposes: ['Analytics'], linkedToUser: false }],
    confirmed: {},
  });
  expect(r.found).toEqual(expect.arrayContaining(['Bundle ID com.example.lettra (app.json)', 'AI service: Anthropic (Claude) (@anthropic-ai/sdk)', 'Service: PostHog (posthog-react-native)']));
  expect(r.missing.map((m: any) => m.what)).toContain('What data Anthropic (Claude) receives');
  expect(r.unconfirmed).toEqual(['aiServices', 'services', 'encryption', 'ageRating', 'signIn']);
});

test('profile_init also takes what App Store Connect already knows, and saves the contact privately', async () => {
  const dir = expoProject();
  const fake = specFake(ascHandlers());
  const c = ctxWith(fake);
  const r = text(await byName('profile_init').run({ projectDir: dir }, c));
  expect(fake.problems).toEqual([]);
  expect(r.appStoreConnect).toBe('checked');
  const p = loadProfile(dir);
  expect(p.primaryLocale).toBe('en-GB');
  expect(p.contentRights).toBe('DOES_NOT_USE_THIRD_PARTY_CONTENT');
  expect(p.ageRating).toEqual({ ...FULL_AGE_RATING, profanityOrCrudeHumor: 'INFREQUENT_OR_MILD' });
  expect(p.signIn.required).toBe(false);
  expect(getContact(loadConfig(c.deps))).toEqual({ firstName: 'Vee', lastName: 'Tester', phone: '+44 20 7946 0000', email: 'review@example.com' });
  expect(JSON.stringify(loadConfig(c.deps))).not.toContain('never-saved');
  expect(readFileSync(join(dir, 'appforge.json'), 'utf8')).not.toContain('review@example.com');
  expect(r.found).toEqual(expect.arrayContaining(['Age rating answers (App Store Connect)', 'Review contact (App Store Connect), saved outside the project']));
});

test('profile_init takes the export compliance answer from the newest build when the project does not state it', async () => {
  const dir = join(tempDir(), 'plain');
  mkdirSync(dir);
  writeFileSync(join(dir, 'app.json'), JSON.stringify({ expo: { name: 'Lettra', ios: { bundleIdentifier: 'com.example.lettra' } } }));
  const builds = [
    res('builds', 'b2', { version: '2', processingState: 'VALID', expired: false }),
    res('builds', 'b1', { version: '1', processingState: 'VALID', expired: false, usesNonExemptEncryption: false }),
  ];
  const fake = specFake({ ...ascHandlers(), builds_get_collection: () => ({ data: builds }) });
  const r = text(await byName('profile_init').run({ projectDir: dir }, ctxWith(fake)));
  expect(fake.problems).toEqual([]);
  expect(loadProfile(dir).encryption.usesNonExemptEncryption).toBe(false);
  expect(r.found).toContain('Export compliance answer: does not use non-exempt encryption (build 1 in App Store Connect)');
  expect(r.unconfirmed).toContain('encryption');
});

test('profile_init on a project that has a profile only adds what is new, and keeps edits', async () => {
  const dir = expoProject();
  await byName('profile_init').run({ projectDir: dir }, ctx());
  const edited = { ...loadProfile(dir), about: { summary: 'My words.', features: [] }, services: [] };
  writeFileSync(join(dir, 'appforge.json'), JSON.stringify(edited));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@anthropic-ai/sdk': '1', '@sentry/react-native': '6' } }));
  const r = text(await byName('profile_init').run({ projectDir: dir }, ctx()));
  const p = loadProfile(dir);
  expect(p.about.summary).toBe('My words.');
  expect(p.aiServices).toHaveLength(1);
  expect(p.services.map((s) => s.name)).toEqual(['Sentry']);
  expect(r.added).toEqual(['Service: Sentry (@sentry/react-native)']);
});

test('profile_init needs a bundle ID from somewhere', async () => {
  const r = await byName('profile_init').run({ projectDir: tempDir() }, ctx());
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('I could not find the bundle ID');
  const dir = tempDir();
  await byName('profile_init').run({ projectDir: dir, bundleId: 'com.example.given' }, ctx());
  expect(loadProfile(dir).bundleId).toBe('com.example.given');
});

test('profile_init works in read-only mode, because it only writes on this computer', async () => {
  const dir = expoProject();
  const r = await byName('profile_init').run({ projectDir: dir }, ctx({ APPFORGE_READ_ONLY: '1' }));
  expect(r.isError).toBeUndefined();
  expect(existsSync(join(dir, 'appforge.json'))).toBe(true);
});

test('profile_check reports gaps and says when the profile is ready', async () => {
  const dir = expoProject();
  await byName('profile_init').run({ projectDir: dir }, ctx());
  const r = text(await byName('profile_check').run({ projectDir: dir }, ctx()));
  expect(r.ready).toBe(false);
  expect(r.unconfirmed.map((u: any) => u.group)).toEqual(['aiServices', 'services', 'encryption', 'ageRating', 'signIn']);
  expect(r.unconfirmed[2]).toEqual({ group: 'encryption', title: 'Export compliance', facts: ['The app does not use non-exempt encryption.'] });
  expect(r.next).toContain('profile_confirm');
});

test('profile_confirm shows the facts first, then marks the groups confirmed', async () => {
  const dir = projectWith({ ...fullProfile(), confirmed: {} });
  const c = ctx();
  const p = text(await byName('profile_confirm').run({ projectDir: dir, groups: ['encryption', 'signIn'] }, c));
  expect(p.needsConfirm).toBe(true);
  expect(p.preview).toEqual({
    confirms: [
      { group: 'encryption', title: 'Export compliance', facts: ['The app does not use non-exempt encryption (Only standard HTTPS).'] },
      { group: 'signIn', title: 'Sign-in', facts: ['Reviewers do not need to sign in.'] },
    ],
    note: 'Show these to the developer and ask if they are right before confirming.',
  });
  expect(isConfirmed(loadProfile(dir), 'encryption')).toBe(false);
  const r = text(await byName('profile_confirm').run({ projectDir: dir, groups: ['encryption', 'signIn'], confirm: p.confirm }, c));
  expect(r.confirmed).toEqual(['encryption', 'signIn']);
  expect(r.stillUnconfirmed).toEqual(['aiServices', 'services', 'ageRating']);
  expect(isConfirmed(loadProfile(dir), 'encryption')).toBe(true);
});

test('profile_confirm with no groups takes every unconfirmed one, and refuses a group with unanswered facts', async () => {
  const dir = projectWith({ ...fullProfile(), confirmed: {} });
  const c = ctx();
  const p = text(await byName('profile_confirm').run({ projectDir: dir }, c));
  expect(p.preview.confirms.map((x: any) => x.group)).toEqual(['aiServices', 'services', 'encryption', 'ageRating', 'signIn']);
  const dir2 = projectWith({ bundleId: 'com.example.a' });
  const r = await byName('profile_confirm').run({ projectDir: dir2, groups: ['encryption'] }, c);
  expect(r.isError).toBe(true);
  expect(raw(r)).toBe('Export compliance cannot be confirmed yet: The export compliance question is not answered yet. Fill it in appforge.json first.');
});

test('if the profile changes between the preview and the confirm, nothing is confirmed', async () => {
  const dir = projectWith({ ...fullProfile(), confirmed: {} });
  const c = ctx();
  const p = text(await byName('profile_confirm').run({ projectDir: dir, groups: ['encryption'] }, c));
  writeFileSync(join(dir, 'appforge.json'), JSON.stringify({ ...loadProfile(dir), encryption: { usesNonExemptEncryption: true } }));
  const r = text(await byName('profile_confirm').run({ projectDir: dir, groups: ['encryption'], confirm: p.confirm }, c));
  expect(r.changed).toContain('has changed since the preview, so nothing was done');
  expect(JSON.stringify(r.preview)).toContain('uses non-exempt encryption');
  expect(isConfirmed(loadProfile(dir), 'encryption')).toBe(false);
});

test('text_check returns the verdict and a cleaned copy', async () => {
  const r = text(await byName('text_check').run({ text: '**Hello** reviewer', field: 'review-reply' }, ctx()));
  expect(r).toMatchObject({ ok: false, limit: 4000, cleaned: 'Hello reviewer' });
});

test('privacy_sheet returns the paste-ready answers and whether they changed since the last submission', async () => {
  const dir = projectWith(fullProfile());
  const r = text(await byName('privacy_sheet').run({ projectDir: dir }, ctx()));
  expect(r.collectsData).toBe(true);
  expect(r.text).toContain('User Content > Gameplay Content');
  expect(r.changedSinceLastSubmission).toBe(true);
  expect(r.unconfirmed).toEqual([]);
});

test('contact_set saves the review contact outside the project', async () => {
  const c = ctx();
  const r = text(await byName('contact_set').run({ firstName: 'Vee', lastName: 'Tester', phone: '+44 20 7946 0000', email: 'review@example.com' }, c));
  expect(r.saved).toBe(true);
  expect(getContact(loadConfig(c.deps))!.email).toBe('review@example.com');
  const bad = await byName('contact_set').run({ firstName: 'V', lastName: 'T', phone: '1', email: 'nope' }, c);
  expect(bad.isError).toBe(true);
});
