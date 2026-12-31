import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { loadProfile, saveProfile } from '../src/profile/load.js';
import { profileGaps } from '../src/profile/gaps.js';
import { getContact, getDemoPassword, getTesters, loadState, saveState, setTesters } from '../src/profile/private.js';
import { buildPrivacySheet, privacyHash } from '../src/profile/privacy-sheet.js';
import { AGE_RATING_QUESTIONS, confirmGroup, describeGroup, isConfirmed, parseProfile } from '../src/profile/schema.js';
import { checkText } from '../src/profile/text.js';
import { tempDir, testDeps } from './helpers/deps.js';
import { fullProfile, projectWith, withContact } from './helpers/profile.js';

test('a minimal profile gets defaults, and keeps keys it does not know', () => {
  const p = parseProfile({ bundleId: 'com.example.a', myOwnKey: 1 }, 'x');
  expect(p).toMatchObject({
    version: 1, bundleId: 'com.example.a', about: { summary: '', features: [] }, signIn: { required: null },
    aiServices: [], services: [], encryption: { usesNonExemptEncryption: null }, ageRating: {}, release: 'manual',
    testflight: { whatToTest: '', privateGroup: 'Friends and Family', publicGroup: 'Public Testers' }, confirmed: {}, myOwnKey: 1,
  });
});
test('a broken profile says which field is wrong', () => {
  expect(() => parseProfile({ bundleId: 'com.example.a', release: 'soon' }, '/p/appforge.json')).toThrow(/\/p\/appforge.json is not a valid profile:[\s\S]*release/);
  expect(() => parseProfile({ bundleId: 'com.example.a', services: [{ name: 'X', purpose: 'p', dataTypes: ['Shoe Size'], linkedToUser: false, usedForTracking: false }] }, 'f'))
    .toThrow(/Shoe Size/);
});
test('load and save round-trip, and a missing file points to profile_init', () => {
  const dir = projectWith(fullProfile());
  const p = loadProfile(dir);
  saveProfile(dir, { ...p, release: 'phased' });
  expect(loadProfile(dir).release).toBe('phased');
  expect(readFileSync(join(dir, 'appforge.json'), 'utf8').endsWith('}\n')).toBe(true);
  const empty = tempDir();
  expect(() => loadProfile(empty)).toThrow(`There is no appforge.json in ${empty}. Run profile_init on that folder first.`);
  writeFileSync(join(empty, 'appforge.json'), '{ nope');
  expect(() => loadProfile(empty)).toThrow('is not valid JSON');
});
test('a group is confirmed only while its contents stay the same', () => {
  let p = parseProfile({ bundleId: 'com.example.a', encryption: { usesNonExemptEncryption: false } }, 'x');
  expect(isConfirmed(p, 'encryption')).toBe(false);
  p = confirmGroup(p, 'encryption');
  expect(isConfirmed(p, 'encryption')).toBe(true);
  expect(isConfirmed({ ...p, encryption: { usesNonExemptEncryption: true } }, 'encryption')).toBe(false);
  expect(isConfirmed(p, 'aiServices')).toBe(false);
});
test('describeGroup puts the facts in plain words', () => {
  const p = fullProfile();
  expect(describeGroup(p, 'aiServices')).toEqual([
    'Anthropic (Claude): Writes a hint for the daily word. It receives: The letters guessed so far. No account or device details.',
  ]);
  expect(describeGroup(p, 'services')).toEqual(['PostHog: Product analytics. Collects Product Interaction. Not linked to the user. Not used for tracking.']);
  expect(describeGroup(p, 'encryption')).toEqual(['The app does not use non-exempt encryption (Only standard HTTPS).']);
  expect(describeGroup(p, 'signIn')).toEqual(['Reviewers do not need to sign in.']);
  expect(describeGroup(p, 'ageRating')[0]).toBe(`All ${AGE_RATING_QUESTIONS.length} age rating questions are answered "none" or "no".`);
  expect(describeGroup(parseProfile({ bundleId: 'a.b', aiServices: [] }, 'x'), 'aiServices')).toEqual(['The app uses no AI services.']);
  expect(describeGroup(fullProfile({ ageRating: { ...p.ageRating, profanityOrCrudeHumor: 'INFREQUENT_OR_MILD', userGeneratedContent: true } }), 'ageRating'))
    .toEqual(['Profanity or crude humor: infrequent or mild', 'User generated content: yes', 'Every other age rating question is answered "none" or "no".']);
});
test('gaps: a full profile with a contact has none', () => {
  const deps = withContact(testDeps());
  expect(profileGaps(fullProfile(), loadConfig(deps), deps)).toEqual({ missing: [], unconfirmed: [] });
});
test('gaps: lists what is missing, what is unconfirmed, and the private details', () => {
  const deps = testDeps();
  const p = parseProfile({ bundleId: 'com.example.a', signIn: { required: true }, aiServices: [{ name: 'OpenAI', purpose: 'Chat', dataSent: '' }] }, 'x');
  const gaps = profileGaps(p, loadConfig(deps), deps);
  expect(gaps.missing.map((m) => m.what)).toEqual([
    'What the app does, in two or three sentences',
    'How a reviewer reaches each main feature',
    'The demo account username',
    'What data OpenAI receives',
    'The export compliance answer',
    `Age rating answers (${AGE_RATING_QUESTIONS.length} of ${AGE_RATING_QUESTIONS.length} missing)`,
    'Whether the app uses third-party content',
    'What testers should try',
    'The review contact (name, phone, email)',
    'The demo account password',
  ]);
  expect(gaps.missing.find((m) => m.what === 'The demo account password')).toEqual({
    what: 'The demo account password',
    where: `Type it by hand into ${join(deps.configDir, 'config.json')} as "demoPasswords": { "com.example.a": "..." }. No tool accepts it, so it never passes through a conversation.`,
    neededFor: ['app-store', 'testflight'],
  });
  expect(gaps.missing.find((m) => m.what === 'What testers should try')!.neededFor).toEqual(['testflight']);
  expect(gaps.unconfirmed).toEqual(['aiServices', 'services', 'encryption', 'ageRating', 'signIn']);
});
test('private details: contact, demo password, testers, state', () => {
  const deps = testDeps();
  expect(getContact(loadConfig(deps))).toBeUndefined();
  saveConfig(deps, { ...loadConfig(deps), contact: { firstName: 'A', lastName: 'B', phone: '1', email: 'a@example.com' }, demoPasswords: { 'a.b': 'pw' } });
  expect(getContact(loadConfig(deps))).toEqual({ firstName: 'A', lastName: 'B', phone: '1', email: 'a@example.com' });
  expect(getDemoPassword(loadConfig(deps), 'a.b')).toBe('pw');
  expect(getDemoPassword(loadConfig(deps), 'c.d')).toBeUndefined();
  setTesters(deps, 'a.b', 'Friends', [{ email: 'x@example.com' }, { email: 'X@example.com' }, { email: 'y@example.com', firstName: 'Y' }]);
  expect(getTesters(loadConfig(deps), 'a.b', 'Friends')).toEqual([{ email: 'x@example.com' }, { email: 'y@example.com', firstName: 'Y' }]);
  expect(getDemoPassword(loadConfig(deps), 'a.b')).toBe('pw');
  expect(loadState(deps)).toEqual({});
  saveState(deps, { privacy: { 'a.b': 'h' } });
  expect(loadState(deps)).toEqual({ privacy: { 'a.b': 'h' } });
  expect(statSync(join(deps.configDir, 'state.json')).mode & 0o777).toBe(0o600);
});
test('the privacy sheet follows the order of Apple\'s form', () => {
  const p = fullProfile({
    services: [
      { name: 'PostHog', purpose: 'Product analytics', dataTypes: ['Product Interaction', 'Device ID'], purposes: ['Analytics'], linkedToUser: false, usedForTracking: false },
      { name: 'RevenueCat', purpose: 'Purchases', dataTypes: ['Purchase History', 'Device ID'], linkedToUser: true, usedForTracking: false },
    ],
  });
  const sheet = buildPrivacySheet(p);
  expect(sheet.collectsData).toBe(true);
  expect(sheet.tracking).toBe(false);
  expect(sheet.dataTypes).toEqual([
    { category: 'User Content', dataType: 'Gameplay Content', purposes: ['App Functionality'], linkedToUser: false, usedForTracking: false, because: ['Anthropic (Claude)'] },
    { category: 'Identifiers', dataType: 'Device ID', purposes: ['Analytics', 'App Functionality'], linkedToUser: true, usedForTracking: false, because: ['PostHog', 'RevenueCat'] },
    { category: 'Purchases', dataType: 'Purchase History', purposes: ['App Functionality'], linkedToUser: true, usedForTracking: false, because: ['RevenueCat'] },
    { category: 'Usage Data', dataType: 'Product Interaction', purposes: ['Analytics'], linkedToUser: false, usedForTracking: false, because: ['PostHog'] },
  ]);
  expect(sheet.text).toContain('Do you or your third-party partners collect data from this app? Yes');
  expect(sheet.text).toContain('Identifiers > Device ID\n  Used for: Analytics, App Functionality\n  Linked to the user: Yes\n  Used for tracking: No');
  expect(sheet.text).not.toMatch(/[*#`]/);
  const none = buildPrivacySheet(fullProfile({ aiServices: [], services: [] }));
  expect(none.collectsData).toBe(false);
  expect(none.text).toContain('collect data from this app? No');
});
test('the privacy hash changes only when the data collection changes', () => {
  const a = fullProfile();
  expect(privacyHash(a)).toBe(privacyHash(fullProfile({ release: 'phased', about: { summary: 'Different', features: [] } })));
  expect(privacyHash(a)).not.toBe(privacyHash(fullProfile({ services: [] })));
});
test('checkText: limits, markdown and a cleaned copy', () => {
  expect(checkText('Plain words.', 'review-notes')).toEqual({ field: 'review-notes', length: 12, limit: 4000, ok: true, problems: [], cleaned: 'Plain words.' });
  const md = checkText('## Heading\n**Bold** and `code` and [a link](https://example.com)\n- item one\n* item two\n1. first', 'review-reply');
  expect(md.ok).toBe(false);
  expect(md.problems).toEqual(['Contains markdown, which Apple shows literally: headings, bold or italic marks, code marks, links, bullet marks.']);
  expect(md.cleaned).toBe('Heading\nBold and code and a link (https://example.com)\n- item one\n- item two\n1. first');
  const long = checkText('x'.repeat(4001), 'review-notes');
  expect(long.problems).toEqual(['4,001 characters; the limit is 4,000. Cut 1.']);
  expect(checkText('a'.repeat(31), 'name').problems[0]).toContain('the limit is 30');
  expect(checkText('“Smart” quotes — and dashes…', 'review-notes').ok).toBe(true);
  expect(checkText('5 * 3 = 15 and snake_case_name', 'review-notes').ok).toBe(true);
  expect(checkText('one,two', 'keywords').limit).toBe(100);
});
