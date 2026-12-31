import { clearTokens } from '../src/core/jwt.js';
import { releaseTools } from '../src/jobs/release.js';
import { shipTools } from '../src/jobs/ship.js';
import '../src/jobs/testflight.js';
import { loadProfile } from '../src/profile/load.js';
import { loadState } from '../src/profile/private.js';
import { buildReviewNotes } from '../src/profile/notes.js';
import { isConfirmed } from '../src/profile/schema.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { fullProfile, projectWith, withContact } from './helpers/profile.js';
import { res } from './helpers/spec-fake.js';
import { defaultWorld, worldFake, type World } from './helpers/world.js';

const tool = (n: string) => [...releaseTools, ...shipTools].find((t) => t.name === n)!;
beforeEach(() => clearTokens());

function setup(profileOver: Record<string, unknown> = {}, tweak?: (w: World) => void, env: Record<string, string> = {}) {
  const w = defaultWorld();
  tweak?.(w);
  const fake = worldFake(w);
  const c = ctxWith(fake);
  Object.assign(c.deps.env, env);
  withContact(c.deps);
  const profile = fullProfile(profileOver);
  const dir = projectWith('confirmed' in profileOver ? { ...profile, confirmed: profileOver.confirmed } : profile);
  const run = async (name: string, args: Record<string, unknown> = {}) => tool(name).run({ projectDir: dir, ...args }, c);
  return { w, fake, c, dir, run };
}
const newVersion = (w: World) => w.versions.find((v) => v.attributes.versionString === '1.2')!;
const setWhatsNew = (w: World) => { w.localizations[newVersion(w).id]![0]!.attributes.whatsNew = 'New hints.'; };
const PRIVACY = 'App Privacy answers need entering by hand in App Store Connect';

test('review notes are assembled from the profile in a fixed plain-text layout', () => {
  const notes = buildReviewNotes(fullProfile({ reviewNotes: 'Ads may not fill before launch.' }));
  expect(notes).toBe([
    'WHAT THE APP DOES',
    'Lettra is a daily word game. Players guess a hidden word in six tries.',
    '',
    'HOW TO REACH EACH FEATURE',
    '- Daily puzzle: Opens on launch. Type a word and press Enter.',
    '',
    'SIGN-IN',
    'No sign-in is needed to use the app.',
    '',
    'AI SERVICES',
    '- Anthropic (Claude): Writes a hint for the daily word. Data it receives: The letters guessed so far. No account or device details.',
    '',
    'OTHER THIRD-PARTY SERVICES',
    '- PostHog: Product analytics.',
    '',
    'OTHER NOTES',
    'Ads may not fill before launch.',
  ].join('\n'));
  const signIn = buildReviewNotes(fullProfile({ signIn: { required: true, demoUsername: 'demo@example.com', notes: 'Use Sign in with email.' }, aiServices: [], services: [] }));
  expect(signIn).toContain('SIGN-IN\nSign in with the demo account given under Sign-In Information. Use Sign in with email.');
  expect(signIn).toContain('AI SERVICES\nThis app uses no AI services.');
  expect(signIn).not.toContain('OTHER THIRD-PARTY');
});

test('release_check says what it would do and changes nothing', async () => {
  const { w, fake, run } = setup();
  const r = text(await run('release_check'));
  expect(fake.problems).toEqual([]);
  expect(r).toMatchObject({ app: 'Lettra (com.example.lettra)', version: '1.2', build: '42', blocked: [] });
  expect(r.wouldDo).toEqual([
    'Answer export compliance on build 42: does not use non-exempt encryption',
    'Create version 1.2 (released by hand after approval)',
    'Attach build 42 to version 1.2',
    'Fill in App Review information: contact, sign-in details, review notes',
  ]);
  expect(r.notes).toContain('Version 1.2 does not exist yet, so its listing text and screenshots are checked once release_prepare or ship has created it.');
  expect(fake.calls.every((c) => c.method === 'GET')).toBe(true);
  expect(w.versions).toHaveLength(1);
});

test('release_prepare fills everything it can from the profile and reports what is left', async () => {
  const { w, fake, run } = setup();
  const r = text(await run('release_prepare'));
  expect(fake.problems).toEqual([]);
  expect(r.done).toEqual([
    'Answered export compliance on build 42: does not use non-exempt encryption',
    'Created version 1.2 (released by hand after approval)',
    'Attached build 42 to version 1.2',
    'Filled in App Review information: contact, sign-in details, review notes',
  ]);
  const v = newVersion(w);
  expect(v.attributes).toMatchObject({ versionString: '1.2', platform: 'IOS', releaseType: 'MANUAL' });
  expect(w.versionBuild[v.id]).toBe('b42');
  expect(w.builds[0]!.attributes.usesNonExemptEncryption).toBe(false);
  expect(w.reviewDetails[v.id]!.attributes).toMatchObject({
    contactFirstName: 'Vee', contactLastName: 'Tester', contactPhone: '+44 20 7946 0000', contactEmail: 'review@example.com',
    demoAccountRequired: false, notes: buildReviewNotes(fullProfile()),
  });
  expect(r.blocked).toEqual(['en-GB: the "What\'s New" text is missing. Write it and set it with listing_set.']);
  expect(r.needsYou.map((n: any) => n.what)).toEqual([PRIVACY]);
  expect(r.needsYou[0].holdsSubmit).toBe(true);
  // A second run has nothing left to fill.
  expect(text(await run('release_prepare')).done).toEqual([]);
});

test('ship: fills, waits for the privacy answers, then hands over the one live step', async () => {
  const { w, fake, c, dir, run } = setup();
  let r = text(await run('ship', { to: 'app-store' }));
  expect(r.done).toHaveLength(4);
  expect(r.submit).toBeUndefined();
  setWhatsNew(w);
  r = text(await run('ship', { to: 'app-store' }));
  expect(r.done).toEqual([]);
  expect(r.blocked).toEqual([]);
  expect(r.needsYou.map((n: any) => n.what)).toEqual([PRIVACY]);
  expect(r.needsYou[0].sheet).toContain('User Content > Gameplay Content');
  expect(r.submit).toBeUndefined();
  expect(r.next).toContain('privacyUpdated');

  r = text(await run('ship', { to: 'app-store', privacyUpdated: true }));
  expect(r.needsYou).toEqual([]);
  expect(r.submit).toMatchObject({ tool: 'release_submit', arguments: { projectDir: dir } });
  expect(r.submit.preview).toMatchObject({
    submits: 'Lettra 1.2 (build 42) to App Review',
    afterApproval: 'You release it by hand (release_now).',
    alsoSubmits: [],
    exportCompliance: 'does not use non-exempt encryption',
    signIn: 'No sign-in needed',
  });
  expect(r.submit.preview.reviewNotes).toContain('Anthropic (Claude)');
  expect(w.reviewSubmissions).toEqual([]);

  const done = text(await run('release_submit', { confirm: r.submit.confirm }));
  expect(fake.problems).toEqual([]);
  expect(done).toMatchObject({ submitted: 'Lettra 1.2 (build 42)', state: 'WAITING_FOR_REVIEW' });
  expect(w.reviewSubmissions[0]!.attributes.state).toBe('WAITING_FOR_REVIEW');
  expect(w.submissionItems[w.reviewSubmissions[0]!.id]!.map((i) => (i.relationships as any).appStoreVersion.data.id)).toEqual([newVersion(w).id]);
  expect(loadState(c.deps).privacy?.['com.example.lettra']).toBeTruthy();

  r = text(await run('ship', { to: 'app-store' }));
  expect(r.blocked).toEqual(['Version 1.2 is already with App Review (waiting for review). Follow it with release_status, or withdraw it with release_cancel.']);
  expect(r.submit).toBeUndefined();
});

test('release_submit on its own previews first, and refuses while anything holds it back', async () => {
  const { w, run } = setup();
  await run('release_prepare');
  let r = await run('release_submit');
  expect(r.isError).toBe(true);
  expect(raw(r)).toContain('Not ready to submit');
  expect(raw(r)).toContain('What\'s New');
  setWhatsNew(w);
  await run('ship', { to: 'app-store', privacyUpdated: true });
  const p = text(await run('release_submit'));
  expect(p.needsConfirm).toBe(true);
  expect(p.preview.submits).toBe('Lettra 1.2 (build 42) to App Review');
  expect(w.reviewSubmissions).toEqual([]);
});

test('a value in App Store Connect that differs from the profile is never overwritten silently', async () => {
  const { w, dir, run } = setup({}, (world) => { world.ageRating.attributes.profanityOrCrudeHumor = 'INFREQUENT_OR_MILD'; });
  let r = text(await run('release_prepare'));
  const conflict = r.needsYou.find((n: any) => n.what === 'Age rating: App Store Connect and the profile disagree');
  expect(conflict).toMatchObject({
    holdsSubmit: true,
    appStoreConnect: { profanityOrCrudeHumor: 'INFREQUENT_OR_MILD' },
    profile: { profanityOrCrudeHumor: 'NONE' },
  });
  expect(conflict.how).toContain('adopt: ["ageRating"]');
  expect(conflict.how).toContain('overwrite: ["ageRating"]');
  expect(w.ageRating.attributes.profanityOrCrudeHumor).toBe('INFREQUENT_OR_MILD');

  r = text(await run('release_prepare', { adopt: ['ageRating'] }));
  expect(r.done).toContain('Took the age rating answers from App Store Connect into the profile');
  expect(loadProfile(dir).ageRating.profanityOrCrudeHumor).toBe('INFREQUENT_OR_MILD');
  expect(isConfirmed(loadProfile(dir), 'ageRating')).toBe(false);
  expect(r.needsYou.map((n: any) => n.what)).not.toContain('Age rating: App Store Connect and the profile disagree');
});

test('overwrite replaces the value in App Store Connect with the profile\'s', async () => {
  const { w, run } = setup({}, (world) => { world.ageRating.attributes.profanityOrCrudeHumor = 'INFREQUENT_OR_MILD'; });
  const r = text(await run('release_prepare', { overwrite: ['ageRating'] }));
  expect(r.done).toContain('Overwrote the age rating answers in App Store Connect with the profile\'s');
  expect(w.ageRating.attributes.profanityOrCrudeHumor).toBe('NONE');
});

test('missing age rating answers are filled; an unconfirmed group is not written and holds the submit', async () => {
  const blank = (world: World) => { world.ageRating.attributes.gambling = null; world.ageRating.attributes.contests = null; };
  let s = setup({}, blank);
  let r = text(await s.run('release_prepare'));
  expect(r.done).toContain('Filled in the missing age rating answers (2)');
  expect(s.w.ageRating.attributes).toMatchObject({ gambling: false, contests: 'NONE' });

  s = setup({ confirmed: {} }, blank);
  r = text(await s.run('ship', { to: 'app-store', privacyUpdated: true }));
  expect(s.w.ageRating.attributes.gambling).toBeNull();
  expect(s.w.builds[0]!.attributes.usesNonExemptEncryption).toBeUndefined();
  expect(r.needsYou.map((n: any) => n.what)).toEqual(expect.arrayContaining([
    'The profile\'s "AI services" facts are not confirmed',
    'The profile\'s "Age rating" facts are not confirmed',
    'The profile\'s "Export compliance" facts are not confirmed',
  ]));
  expect(r.submit).toBeUndefined();
});

test('blocked: build still processing, failed build, version number already live', async () => {
  let s = setup({}, (w) => { w.builds[0]!.attributes.processingState = 'PROCESSING'; });
  expect(text(await s.run('release_check')).blocked).toEqual(['Build 42 (1.2) is still processing. Wait for it with build_status (waitMinutes), then run this again.']);
  s = setup({}, (w) => { w.builds[0]!.attributes.processingState = 'INVALID'; });
  expect(text(await s.run('release_check')).blocked).toEqual(['Build 42 (1.2) did not pass processing (INVALID). Upload a fixed build.']);
  s = setup({}, (w) => { w.builds.shift(); });
  expect(text(await s.run('release_check')).blocked).toEqual(['Version 1.1 is already on the App Store. The next build needs a higher version number.']);
  s = setup({}, (w) => { w.builds = []; });
  expect(text(await s.run('release_check')).blocked).toEqual(['There is no build yet. Upload one (build_upload, EAS or Xcode), then run this again.']);
});

test('blocked: missing listing text, over-long text, no screenshots, no price', async () => {
  const s = setup({}, (w) => { w.hasPrice = false; });
  await s.run('release_prepare');
  const loc = s.w.localizations[newVersion(s.w).id]![0]!;
  Object.assign(loc.attributes, { whatsNew: 'x'.repeat(4001), description: null, keywords: 'k'.repeat(101) });
  s.w.screenshotSets[loc.id] = [];
  s.w.appInfoLocalizations[0]!.attributes.privacyPolicyUrl = null;
  const r = text(await s.run('release_check'));
  expect(r.blocked).toEqual([
    'en-GB: the description is missing. Write it and set it with listing_set.',
    'en-GB: the keywords are 101 characters; the limit is 100.',
    'en-GB: the "What\'s New" text is 4,001 characters; the limit is 4,000.',
    'en-GB: the privacy policy URL is missing. Set it with listing_set.',
    'There are no iPhone screenshots (6.9-inch or 6.5-inch) for en-GB. Upload them with screenshots_upload.',
    'The app has no price set (free is a price too). Set it in App Store Connect under Pricing and Availability.',
  ]);
});

test('a first release does not need "What\'s New"', async () => {
  const s = setup({}, (w) => {
    w.versions = [res('appStoreVersions', 'v10', { versionString: '1.2', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS', releaseType: 'MANUAL' })];
    w.versionBuild = { v10: null };
    w.localizations = { v10: [res('appStoreVersionLocalizations', 'l10', { locale: 'en-GB', description: 'd', keywords: 'k', supportUrl: 'https://example.com' })] };
    w.screenshotSets = { l10: [res('appScreenshotSets', 's10', { screenshotDisplayType: 'APP_IPHONE_65' })] };
    w.screenshots = { s10: [res('appScreenshots', 'x', { fileName: 'a.png' })] };
  });
  const r = text(await s.run('release_prepare'));
  expect(r.blocked).toEqual([]);
  expect(r.done).not.toContain('Created version 1.2 (released by hand after approval)');
});

test('the open version does not match the build: asks, and renames only when told to', async () => {
  const s = setup({}, (w) => {
    w.versions.push(res('appStoreVersions', 'v13', { versionString: '1.3', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS', releaseType: 'MANUAL' }));
    w.versionBuild.v13 = null;
    w.localizations.v13 = [res('appStoreVersionLocalizations', 'l13', { locale: 'en-GB', description: 'd', keywords: 'k', supportUrl: 'https://example.com', whatsNew: 'n' })];
    w.screenshotSets.l13 = w.screenshotSets.loc11!;
  });
  let r = text(await s.run('release_prepare'));
  expect(r.needsYou[0]).toMatchObject({
    what: 'App Store Connect has version 1.3 open, but the newest build is 1.2 (42)',
    how: 'Upload a build for 1.3, or call again with renameVersion: true to rename the open version to 1.2.',
    holdsSubmit: true,
  });
  expect(s.w.versionBuild.v13).toBeNull();
  r = text(await s.run('release_prepare', { renameVersion: true }));
  expect(r.done).toEqual(expect.arrayContaining(['Renamed version 1.3 to 1.2', 'Attached build 42 to version 1.2']));
  expect(s.w.versions[1]!.attributes.versionString).toBe('1.2');
});

test('a build numbered 1.3.0 belongs to App Store version 1.3', async () => {
  const s = setup({}, (w) => {
    w.versions.push(res('appStoreVersions', 'v13', { versionString: '1.3', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS', releaseType: 'MANUAL' }));
    w.versionBuild.v13 = null;
    w.localizations.v13 = [res('appStoreVersionLocalizations', 'l13', { locale: 'en-GB', description: 'd', keywords: 'k', supportUrl: 'https://example.com', whatsNew: 'n' })];
    w.screenshotSets.l13 = w.screenshotSets.loc11!;
    w.preReleaseVersions[0]!.attributes.version = '1.3.0';
  });
  const r = text(await s.run('release_prepare'));
  expect(s.fake.problems).toEqual([]);
  expect(r.needsYou.map((n: any) => n.what).filter((w: string) => w.includes('open, but the newest build'))).toEqual([]);
  expect(r.done).toContain('Attached build 42 to version 1.3');
  expect(s.w.versionBuild.v13).toBe('b42');
  expect(s.w.versions).toHaveLength(2);
  expect(s.w.versions[1]!.attributes.versionString).toBe('1.3');
});

test('a build numbered 1.1.0 is blocked when 1.1 is already on the App Store', async () => {
  const s = setup({}, (w) => { w.preReleaseVersions[0]!.attributes.version = '1.1.0'; });
  const r = text(await s.run('release_check'));
  expect(r.blocked).toEqual(['Version 1.1 is already on the App Store. The next build needs a higher version number.']);
});

const rejectedWorld = (w: World) => {
  w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'REJECTED', platform: 'IOS', releaseType: 'MANUAL' }));
  w.versionBuild.v12 = 'b42';
  w.builds[0]!.attributes.usesNonExemptEncryption = false;
  w.localizations.v12 = [res('appStoreVersionLocalizations', 'l12', { locale: 'en-GB', description: 'd', keywords: 'k', supportUrl: 'https://example.com', whatsNew: 'n' })];
  w.screenshotSets.l12 = w.screenshotSets.loc11!;
  w.reviewSubmissions.push(res('reviewSubmissions', 'sub9', { platform: 'IOS', state: 'UNRESOLVED_ISSUES' }));
  w.submissionItems.sub9 = [res('reviewSubmissionItems', 'i9', { state: 'REJECTED' }, { appStoreVersion: { data: { type: 'appStoreVersions', id: 'v12' } } })];
};

test('after a rejection, ship hands over review_resubmit, and release_submit points there too', async () => {
  const s = setup({}, rejectedWorld);
  const r = text(await s.run('ship', { to: 'app-store', privacyUpdated: true }));
  expect(r.blocked).toEqual([]);
  expect(r.needsYou.filter((n: any) => n.holdsSubmit)).toEqual([]);
  expect(r.submit).toBeUndefined();
  expect(r.resubmit).toMatchObject({ tool: 'review_resubmit', arguments: { projectDir: s.dir }, preview: { resubmits: 'Lettra 1.2 to App Review', build: 'the same build (42)' } });
  expect(r.next).toContain('review_resubmit');
  expect(raw(await s.run('release_submit'))).toBe('Lettra 1.2 was rejected and its submission is still open. Send it back with review_resubmit, or withdraw it with release_cancel and submit again.');
  expect(s.w.reviewSubmissions).toHaveLength(1);
});

test('release_submit can be run again after it stopped partway', async () => {
  const s = setup({}, (w) => {
    w.iaps = [res('inAppPurchases', 'iap1', { name: 'Hints Pack', productId: 'hints.pack', state: 'READY_TO_SUBMIT' })];
  });
  await s.run('release_prepare');
  setWhatsNew(s.w);
  const vid = newVersion(s.w).id;
  // An earlier run created the submission and added the version, then failed.
  s.w.reviewSubmissions.push(res('reviewSubmissions', 'sub5', { platform: 'IOS', state: 'READY_FOR_REVIEW' }));
  s.w.submissionItems.sub5 = [res('reviewSubmissionItems', 'i5', { state: 'READY_FOR_REVIEW' }, { appStoreVersion: { data: { type: 'appStoreVersions', id: vid } } })];
  const r = text(await s.run('ship', { to: 'app-store', privacyUpdated: true }));
  const done = text(await s.run('release_submit', { confirm: r.submit.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done).toMatchObject({ submitted: 'Lettra 1.2 (build 42)', alsoSubmitted: ['In-app purchase: Hints Pack (hints.pack)'] });
  expect(s.w.reviewSubmissions).toHaveLength(1);
  expect(s.w.submissionItems.sub5!.map((i) => Object.keys(i.relationships as object)[0])).toEqual(['appStoreVersion', 'inAppPurchaseVersion']);
});

test('skipPurchases submits the version alone, and a refused purchase says so', async () => {
  const world = (w: World) => { w.iaps = [res('inAppPurchases', 'iap1', { name: 'Hints Pack', productId: 'hints.pack', state: 'READY_TO_SUBMIT' })]; };
  let s = setup({}, world);
  await s.run('release_prepare');
  setWhatsNew(s.w);
  await s.run('release_prepare', { privacyUpdated: true });
  const p = text(await s.run('release_submit', { skipPurchases: true }));
  expect(p.preview.alsoSubmits).toEqual([]);
  expect(p.preview.notSubmitted).toEqual(['In-app purchase: Hints Pack (hints.pack)']);
  await s.run('release_submit', { skipPurchases: true, confirm: p.confirm });
  expect(s.w.submissionItems[s.w.reviewSubmissions[0]!.id]!.map((i) => Object.keys(i.relationships as object)[0])).toEqual(['appStoreVersion']);
  expect(s.w.reviewSubmissions[0]!.attributes.state).toBe('WAITING_FOR_REVIEW');

  const w2 = defaultWorld();
  world(w2);
  const refusing = worldFake(w2, {
    in_app_purchases_v2_versions_get_to_many_related: () => ({ status: 409, body: { errors: [{ status: '409', code: 'STATE_ERROR', detail: 'Not submittable.' }] } }),
  });
  const c = ctxWith(refusing);
  withContact(c.deps);
  const dir = projectWith(fullProfile());
  const run = (name: string, args: Record<string, unknown> = {}) => tool(name).run({ projectDir: dir, ...args }, c);
  await run('release_prepare');
  setWhatsNew(w2);
  await run('release_prepare', { privacyUpdated: true });
  const p2 = text(await run('release_submit'));
  const failed = raw(await run('release_submit', { confirm: p2.confirm }));
  expect(failed).toContain('Could not add In-app purchase: Hints Pack (hints.pack) to the submission, so nothing was submitted');
  expect(failed).toContain('skipPurchases: true');
  expect(w2.reviewSubmissions[0]!.attributes.state).toBe('READY_FOR_REVIEW');
});

test('purchases that are ready to submit go in with the version', async () => {
  const s = setup({}, (w) => {
    w.iaps = [res('inAppPurchases', 'iap1', { name: 'Hints Pack', productId: 'hints.pack', state: 'READY_TO_SUBMIT' }), res('inAppPurchases', 'iap2', { name: 'Old', productId: 'old', state: 'APPROVED' }), res('inAppPurchases', 'iap3', { name: 'Draft', productId: 'draft', state: 'MISSING_METADATA' })];
    w.subscriptionGroups = [res('subscriptionGroups', 'g1', { referenceName: 'Pro' })];
    w.subscriptions = { g1: [res('subscriptions', 'sub1', { name: 'Pro Monthly', productId: 'pro.monthly', state: 'READY_TO_SUBMIT' })] };
  });
  await s.run('release_prepare');
  setWhatsNew(s.w);
  const r = text(await s.run('ship', { to: 'app-store', privacyUpdated: true }));
  expect(r.submit.preview.alsoSubmits).toEqual(['In-app purchase: Hints Pack (hints.pack)', 'Subscription: Pro Monthly (pro.monthly)']);
  expect(r.needsYou).toEqual([{ what: 'In-app purchase Draft (draft) is missing metadata and will not be submitted', how: 'Finish it in App Store Connect if it should ship with this version.', holdsSubmit: false }]);
  await s.run('release_submit', { confirm: r.submit.confirm });
  expect(s.fake.problems).toEqual([]);
  const items = s.w.submissionItems[s.w.reviewSubmissions[0]!.id]!.map((i) => Object.keys(i.relationships as object)[0]);
  expect(items).toEqual(['appStoreVersion', 'inAppPurchaseVersion', 'subscriptionVersion']);
});

test('review notes written by someone else are a conflict; notes appforge wrote are kept up to date', async () => {
  const s = setup();
  await s.run('release_prepare');
  const detail = s.w.reviewDetails[newVersion(s.w).id]!;
  // The profile changes: appforge wrote the old notes, so it may refresh them.
  const { saveProfile } = await import('../src/profile/load.js');
  saveProfile(s.dir, fullProfile({ reviewNotes: 'Extra.' }));
  let r = text(await s.run('release_prepare'));
  expect(r.done).toEqual(['Updated App Review information: review notes']);
  expect(detail.attributes.notes).toContain('Extra.');
  // Someone edits the notes by hand in App Store Connect.
  detail.attributes.notes = 'Hand-written notes that mention Anthropic (Claude).';
  r = text(await s.run('release_prepare'));
  expect(r.done).toEqual([]);
  expect(r.needsYou.map((n: any) => n.what)).toContain('Review notes: App Store Connect and the profile disagree');
  expect(detail.attributes.notes).toBe('Hand-written notes that mention Anthropic (Claude).');
  r = text(await s.run('release_prepare', { adopt: ['reviewNotes'] }));
  expect(loadProfile(s.dir).customReviewNotes).toBe('Hand-written notes that mention Anthropic (Claude).');
  expect(r.needsYou.map((n: any) => n.what)).not.toContain('Review notes: App Store Connect and the profile disagree');
});

test('custom review notes must still name every AI service', async () => {
  const s = setup({ customReviewNotes: 'Just play the game.' });
  const r = text(await s.run('release_prepare'));
  expect(r.needsYou.map((n: any) => n.what)).toContain('The review notes do not mention Anthropic (Claude)');
});

test('sign-in: the demo password comes from the private config and is never shown', async () => {
  const s = setup({ signIn: { required: true, demoUsername: 'demo@example.com' } });
  let r = text(await s.run('release_prepare'));
  expect(r.needsYou.map((n: any) => n.what)).toContain('The demo account password');
  const { loadConfig, saveConfig } = await import('../src/core/config.js');
  saveConfig(s.c.deps, { ...loadConfig(s.c.deps), demoPasswords: { 'com.example.lettra': 'hunter2-demo' } });
  const out = await s.run('release_prepare');
  expect(raw(out)).not.toContain('hunter2-demo');
  expect(s.w.reviewDetails[newVersion(s.w).id]!.attributes).toMatchObject({ demoAccountRequired: true, demoAccountName: 'demo@example.com', demoAccountPassword: 'hunter2-demo' });
});

test('review notes are not written from facts the developer has not confirmed', async () => {
  const confirmed = { ...fullProfile().confirmed };
  delete (confirmed as Record<string, unknown>).services;
  const s = setup({ confirmed });
  const r = text(await s.run('release_prepare'));
  expect(r.needsYou.map((n: any) => n.what)).toContain('The profile\'s "Other services and SDKs" facts are not confirmed');
  expect(r.done.join(' ')).not.toContain('review notes');
  expect(s.w.reviewDetails[newVersion(s.w).id]?.attributes.notes ?? '').toBe('');
});

test('a phased release is set up for an update when the profile asks for one', async () => {
  const s = setup({ release: 'phased' });
  const r = text(await s.run('release_prepare'));
  expect(r.done).toEqual(expect.arrayContaining(['Created version 1.2 (released automatically after approval, phased over 7 days)', 'Set up a phased release for version 1.2']));
  expect(newVersion(s.w).attributes.releaseType).toBe('AFTER_APPROVAL');
  expect(s.w.phasedReleases[newVersion(s.w).id]!.attributes.phasedReleaseState).toBe('INACTIVE');
});

test('read-only mode blocks release_prepare and ship but not release_check', async () => {
  const s = setup({}, undefined, { APPFORGE_READ_ONLY: '1' });
  expect((await s.run('release_prepare')).isError).toBe(true);
  expect((await s.run('ship', { to: 'app-store' })).isError).toBe(true);
  expect((await s.run('release_check')).isError).toBeUndefined();
});

test('ship drafts the profile itself when the project has none', async () => {
  const s = setup();
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tempDir } = await import('./helpers/deps.js');
  const dir = join(tempDir(), 'fresh');
  mkdirSync(dir);
  writeFileSync(join(dir, 'app.json'), JSON.stringify({ expo: { name: 'Lettra', ios: { bundleIdentifier: 'com.example.lettra' } } }));
  const r = text(await tool('ship').run({ projectDir: dir, to: 'app-store' }, s.c));
  expect(r.done[0]).toBe(`Drafted the profile at ${join(dir, 'appforge.json')} from the project and App Store Connect`);
  expect(r.submit).toBeUndefined();
  expect(r.needsYou.map((n: any) => n.what)).toEqual(expect.arrayContaining(['What the app does, in two or three sentences', 'The profile\'s "AI services" facts are not confirmed']));
  expect(s.w.versions).toHaveLength(2);
});

describe('after submission', () => {
  const inReview = (w: World) => {
    w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'WAITING_FOR_REVIEW', platform: 'IOS', releaseType: 'MANUAL' }));
    w.reviewSubmissions.push(res('reviewSubmissions', 'sub9', { platform: 'IOS', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-02T12:00:00Z' }));
    w.submissionItems.sub9 = [res('reviewSubmissionItems', 'i9', {}, { appStoreVersion: { data: { type: 'appStoreVersions', id: 'v12' } } })];
  };
  const approved = (w: World) => {
    w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'PENDING_DEVELOPER_RELEASE', platform: 'IOS', releaseType: 'MANUAL' }));
  };

  test('release_status shows versions, submissions and what to do next', async () => {
    const s = setup({}, inReview);
    const r = text(await s.run('release_status'));
    expect(s.fake.problems).toEqual([]);
    expect(r).toEqual({
      app: 'Lettra (com.example.lettra)',
      versions: [{ version: '1.2', state: 'waiting for review', release: 'manual' }, { version: '1.1', state: 'ready for distribution', release: 'manual' }],
      submissions: [{ id: 'sub9', state: 'waiting for review', submitted: '2026-12-02T12:00:00Z' }],
      next: [],
    });
    const byRef = text(await tool('release_status').run({ app: 'com.example.lettra' }, s.c));
    expect(byRef.versions).toHaveLength(2);
    expect(raw(await tool('release_status').run({}, s.c))).toBe('Say which app: pass app (bundle ID, name or ID) or projectDir.');
    const a = setup({}, approved);
    expect(text(await a.run('release_status')).next).toEqual(['A version is approved: release it with release_now.']);
  });

  test('release_now previews, then releases the approved version', async () => {
    const s = setup({}, approved);
    const p = text(await s.run('release_now'));
    expect(p.preview).toEqual({ releases: 'Lettra 1.2 to the App Store', rollout: 'To everyone at once' });
    expect(s.w.releaseRequests).toEqual([]);
    const r = text(await s.run('release_now', { confirm: p.confirm }));
    expect(s.fake.problems).toEqual([]);
    expect(r.released).toBe('Lettra 1.2');
    expect(s.w.releaseRequests).toEqual(['v12']);
    const none = setup();
    expect(raw(await none.run('release_now'))).toBe('Lettra has no version that is approved and waiting to be released.');
  });

  test('release_cancel previews, then withdraws the submission', async () => {
    const s = setup({}, inReview);
    const p = text(await s.run('release_cancel'));
    expect(p.preview).toMatchObject({ withdraws: 'Lettra 1.2 from App Review', now: 'waiting for review' });
    const r = text(await s.run('release_cancel', { confirm: p.confirm }));
    expect(s.fake.problems).toEqual([]);
    expect(r).toEqual({ withdrawn: 'Lettra 1.2', state: 'canceling' });
    expect(s.fake.bodies['review_submissions_update_instance']![0].data.attributes).toEqual({ canceled: true });
    expect(raw(await setup().run('release_cancel'))).toBe('Lettra has nothing with App Review to withdraw.');
  });

  test('release_phased pauses, resumes and completes the rollout of the live version', async () => {
    const s = setup({}, (w) => { w.phasedReleases.v11 = res('appStoreVersionPhasedReleases', 'ph1', { phasedReleaseState: 'ACTIVE', currentDayNumber: 3 }); });
    const p = text(await s.run('release_phased', { action: 'pause' }));
    expect(p.preview).toEqual({ app: 'Lettra', version: '1.1', does: 'Pauses the rollout: no new users get this version until it is resumed', now: 'active' });
    const r = text(await s.run('release_phased', { action: 'pause', confirm: p.confirm }));
    expect(s.fake.problems).toEqual([]);
    expect(r.phasedRelease).toBe('paused');
    expect(s.w.phasedReleases.v11!.attributes.phasedReleaseState).toBe('PAUSED');
    expect(text(await s.run('release_status')).phasedRelease).toEqual({ state: 'paused', day: 3 });
    expect(raw(await setup().run('release_phased', { action: 'complete' }))).toBe('Version 1.1 of Lettra has no phased release.');
  });

  test('release_phased start sets one up on the version that is not live yet', async () => {
    const s = setup({}, approved);
    const p = text(await s.run('release_phased', { action: 'start' }));
    await s.run('release_phased', { action: 'start', confirm: p.confirm });
    expect(s.fake.problems).toEqual([]);
    expect(s.w.phasedReleases.v12!.attributes.phasedReleaseState).toBe('INACTIVE');
  });

  test('every live release tool refuses in read-only mode and without a confirm changes nothing', async () => {
    const s = setup({}, approved, { APPFORGE_READ_ONLY: 'true' });
    for (const [name, args] of [['release_now', {}], ['release_cancel', {}], ['release_phased', { action: 'start' }], ['release_submit', {}]] as const) {
      const r = await s.run(name, args);
      expect(raw(r)).toBe('Read-only mode is on (APPFORGE_READ_ONLY), and this would change App Store Connect.');
    }
    expect(s.fake.calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

test('when a fill fails, the error says what was already done', async () => {
  const w = defaultWorld();
  const fake = worldFake(w, {
    app_store_versions_build_update_to_one_relationship: () => ({ status: 409, body: { errors: [{ status: '409', code: 'STATE_ERROR', detail: 'The build cannot be attached.' }] } }),
  });
  const c = ctxWith(fake);
  withContact(c.deps);
  const dir = projectWith(fullProfile());
  const out = raw(await tool('release_prepare').run({ projectDir: dir }, c));
  expect(out).toContain('Stopped at "Attach build 42 to version 1.2"');
  expect(out).toContain('The build cannot be attached.');
  expect(out).toContain('Already done: Answered export compliance on build 42');
  expect(out).toContain('Created version 1.2');
});

test('ship with an .ipa that App Store Connect does not have yet offers the upload instead of preparing an older build', async (t) => {
  const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { join } = await import('node:path');
  const { tempDir } = await import('./helpers/deps.js');
  if (!existsSync('/usr/bin/plutil') || !existsSync('/usr/bin/zip')) return t.skip();
  const root = tempDir();
  mkdirSync(join(root, 'Payload', 'Lettra.app'), { recursive: true });
  const plist = (build: string) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.2</string><key>CFBundleVersion</key><string>${build}</string></dict></plist>`;
  const makeIpa = (build: string) => {
    writeFileSync(join(root, 'Payload', 'Lettra.app', 'Info.plist'), plist(build));
    const ipa = join(root, `Lettra-${build}.ipa`);
    execFileSync('/usr/bin/zip', ['-qr', ipa, 'Payload'], { cwd: root });
    return ipa;
  };
  for (const to of ['app-store', 'testflight-public']) {
    const s = setup();
    let r = text(await s.run('ship', { to, ipaPath: makeIpa('43') }));
    expect(r.upload).toMatchObject({ tool: 'build_upload', preview: { version: '1.2', buildNumber: '43' } });
    expect(r.next).toContain('build 43 (1.2), which App Store Connect does not have yet');
    expect(r.done).toEqual([]);
    expect(s.fake.calls.every((c) => c.method === 'GET')).toBe(true);
    // Build 42 is already there, so the same call with its .ipa carries on as usual.
    r = text(await s.run('ship', { to, ipaPath: makeIpa('42') }));
    expect(r.upload).toBeUndefined();
    expect(r.done.length).toBeGreaterThan(0);
  }
});
