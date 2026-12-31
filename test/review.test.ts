import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { clearTokens } from '../src/core/jwt.js';
import { reviewTools } from '../src/jobs/review.js';
import { loadProfile } from '../src/profile/load.js';
import { buildReviewNotes } from '../src/profile/notes.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir } from './helpers/deps.js';
import { fullProfile, projectWith, withContact } from './helpers/profile.js';
import { res } from './helpers/spec-fake.js';
import { defaultWorld, worldFake, type World } from './helpers/world.js';

const tool = (n: string) => reviewTools.find((t) => t.name === n)!;
beforeEach(() => clearTokens());

const rejected = (w: World) => {
  w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'REJECTED', platform: 'IOS', releaseType: 'MANUAL' }));
  w.versionBuild.v12 = 'b42';
  w.localizations.v12 = [];
  w.reviewDetails.v12 = res('appStoreReviewDetails', 'rd12', { contactEmail: 'old@example.com', notes: 'Old notes.', demoAccountRequired: false });
  w.reviewSubmissions.push(res('reviewSubmissions', 'sub9', { platform: 'IOS', state: 'UNRESOLVED_ISSUES' }));
  w.submissionItems.sub9 = [res('reviewSubmissionItems', 'i9', { state: 'REJECTED' }, { appStoreVersion: { data: { type: 'appStoreVersions', id: 'v12' } } })];
};
function setup(tweak: (w: World) => void = rejected, profileOver: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const w = defaultWorld();
  tweak(w);
  const fake = worldFake(w);
  const c = ctxWith(fake, { dnsLookup: async () => [{ address: '17.253.144.10', family: 4 as const }], uploadPart: async () => ({ status: 200 }) });
  Object.assign(c.deps.env, env);
  withContact(c.deps);
  const dir = projectWith(fullProfile(profileOver));
  const run = (name: string, args: Record<string, unknown> = {}) => tool(name).run({ projectDir: dir, ...args }, c);
  return { w, fake, c, dir, run };
}

const MESSAGE = `Guideline 2.1 - Information Needed

We need more information about your app before we can continue the review.

Next Steps

Please reply with answers to the following questions:

1. What is the purpose of your app?
2. How do users sign in?
3. Does your app use any third-party AI services? If so, which data is sent to them?

Guideline 5.1.2 - Legal - Privacy - Data Use and Sharing
The app privacy information does not match the data the app collects.`;

test('review_status covers every app and says what needs attention', async () => {
  const s = setup();
  const r = text(await tool('review_status').run({}, s.c));
  expect(s.fake.problems).toEqual([]);
  expect(r.apps).toEqual([
    { app: 'Lettra', bundleId: 'com.example.lettra', versions: [{ version: '1.2', state: 'rejected' }, { version: '1.1', state: 'ready for distribution' }], submission: 'unresolved issues' },
  ]);
  expect(r.needsAttention).toEqual(["Lettra 1.2: rejected. Paste Apple's message into review_reply_prepare."]);
  const calm = text(await tool('review_status').run({}, setup(() => {}).c));
  expect(calm.needsAttention).toEqual([]);
  expect(calm.summary).toBe('1 app checked. Nothing needs attention.');
  const approved = setup((w) => { w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'PENDING_DEVELOPER_RELEASE', platform: 'IOS' })); });
  expect(text(await tool('review_status').run({}, approved.c)).needsAttention).toEqual(['Lettra 1.2: approved and waiting for you to release it (release_now).']);
});

test('review_status flags a build rejected in beta review', async () => {
  const s = setup((w) => { w.betaDetails.b42!.attributes.externalBuildState = 'BETA_REJECTED'; });
  const r = text(await tool('review_status').run({}, s.c));
  expect(s.fake.problems).toEqual([]);
  expect(r.apps[0].testflight).toBe('build 42: beta rejected');
  expect(r.needsAttention).toEqual(['Lettra build 42: rejected in TestFlight beta review. Open the build in App Store Connect to read why.']);
});

test('review_reply_prepare picks out guidelines and questions and returns the matching facts', async () => {
  const s = setup();
  const r = text(await s.run('review_reply_prepare', { message: MESSAGE }));
  expect(r.guidelines).toEqual([
    { number: '2.1', about: 'Performance: App Completeness. Apple could not finish the review: missing information, a crash, or something it could not reach.' },
    { number: '5.1.2', about: 'Privacy: Data Use and Sharing. What the app does with data must match its App Privacy answers and its permission prompts.' },
  ]);
  expect(r.questions).toEqual([
    'What is the purpose of your app?',
    'How do users sign in?',
    'Does your app use any third-party AI services? If so, which data is sent to them?',
  ]);
  expect(r.facts).toMatchObject({
    whatTheAppDoes: 'Lettra is a daily word game. Players guess a hidden word in six tries.',
    signIn: 'No sign-in is needed.',
    aiServices: [{ name: 'Anthropic (Claude)', usedFor: 'Writes a hint for the daily word', dataItReceives: 'The letters guessed so far. No account or device details.' }],
    otherServices: [{ name: 'PostHog', usedFor: 'Product analytics', collects: ['Product Interaction'] }],
  });
  expect(r.reply).toMatchObject({ limit: 4000, plainTextOnly: true, postedBy: 'the developer, by hand' });
  expect(r.reply.how.join(' ')).toContain('text_check');
  expect(r.reply.how.join(' ')).toContain('list every one');
  expect(r.alsoCheck).toContain('Guideline 5.1.2 is about App Privacy: compare privacy_sheet with what is entered in App Store Connect.');
  expect(r.unconfirmed).toEqual([]);
});

test('review_reply_prepare says what the profile cannot answer', async () => {
  const s = setup(rejected, { about: { summary: '', features: [] } });
  const r = text(await s.run('review_reply_prepare', { message: 'Guideline 4.3 - Design - Spam' }));
  expect(r.guidelines[0].number).toBe('4.3');
  expect(r.questions).toEqual([]);
  expect(r.missing).toEqual(['What the app does, in two or three sentences', 'How a reviewer reaches each main feature']);
});

test('review_notes_set writes the standard notes, contact and sign-in details to the open version', async () => {
  const s = setup();
  const r = text(await s.run('review_notes_set'));
  expect(s.fake.problems).toEqual([]);
  expect(r).toMatchObject({ app: 'Lettra', version: '1.2', wrote: ['review notes', 'sign-in details'], kept: ['contact (already in App Store Connect)'] });
  expect(s.w.reviewDetails.v12!.attributes).toMatchObject({ notes: buildReviewNotes(fullProfile()), contactEmail: 'old@example.com', demoAccountRequired: false });
});

test('review_notes_set will not write standard notes from unconfirmed or unanswered facts', async () => {
  const confirmed = { ...fullProfile().confirmed };
  delete (confirmed as Record<string, unknown>).services;
  let s = setup(rejected, {});
  writeFileSync(join(s.dir, 'appforge.json'), JSON.stringify({ ...fullProfile(), confirmed }));
  expect(raw(await s.run('review_notes_set'))).toBe('Nothing was changed. The standard notes are built from the profile, and these facts are not confirmed yet: Other services and SDKs. Run profile_confirm first, or pass your own text.');
  s = setup(rejected, {});
  writeFileSync(join(s.dir, 'appforge.json'), JSON.stringify({ ...fullProfile(), signIn: { required: null } }));
  expect(raw(await s.run('review_notes_set'))).toContain('these facts are not confirmed yet: Sign-in');
  expect(s.w.reviewDetails.v12!.attributes.notes).toBe('Old notes.');
});

test('review_notes_set keeps a different demo account in App Store Connect unless told to replace it', async () => {
  const world = (w: World) => { rejected(w); Object.assign(w.reviewDetails.v12!.attributes, { demoAccountRequired: true, demoAccountName: 'old@example.com', demoAccountPassword: 'old-pass' }); };
  const s = setup(world, { signIn: { required: true, demoUsername: 'new@example.com' } });
  let r = text(await s.run('review_notes_set'));
  expect(r.kept).toContain('sign-in details (App Store Connect has demo account old@example.com, the profile has new@example.com: pass overwriteSignIn: true to replace it)');
  expect(s.w.reviewDetails.v12!.attributes).toMatchObject({ demoAccountName: 'old@example.com', demoAccountPassword: 'old-pass' });
  // Replacing the account needs its password, or the new name would be left with the old password.
  expect(raw(await s.run('review_notes_set', { overwriteSignIn: true }))).toContain('The demo account password for new@example.com is not in the private config');
  expect(s.w.reviewDetails.v12!.attributes.demoAccountName).toBe('old@example.com');
  saveConfig(s.c.deps, { ...loadConfig(s.c.deps), demoPasswords: { 'com.example.lettra': 'new-pass' } });
  r = text(await s.run('review_notes_set', { overwriteSignIn: true }));
  expect(r.wrote).toContain('sign-in details');
  expect(s.w.reviewDetails.v12!.attributes).toMatchObject({ demoAccountName: 'new@example.com', demoAccountPassword: 'new-pass' });
});

test('review_notes_set takes custom text, checks it, and remembers it in the profile', async () => {
  const s = setup();
  const good = 'Tap Play to start. Hints come from Anthropic (Claude), which receives the guessed letters only.';
  const r = text(await s.run('review_notes_set', { text: good }));
  expect(r.wrote).toContain('review notes');
  expect(s.w.reviewDetails.v12!.attributes.notes).toBe(good);
  expect(loadProfile(s.dir).customReviewNotes).toBe(good);

  const md = await s.run('review_notes_set', { text: '**Tap** Play. Uses Anthropic.' });
  expect(md.isError).toBe(true);
  expect(raw(md)).toContain('Contains markdown');
  const noAi = await s.run('review_notes_set', { text: 'Tap Play to start.' });
  expect(raw(noAi)).toBe('Nothing was changed. The notes do not mention Anthropic (Claude). App Review asks about every AI service and the data it receives.');
  expect(s.w.reviewDetails.v12!.attributes.notes).toBe(good);

  const back = text(await s.run('review_notes_set', { useStandard: true }));
  expect(back.wrote).toContain('review notes');
  expect(loadProfile(s.dir).customReviewNotes).toBeUndefined();
  expect(s.w.reviewDetails.v12!.attributes.notes).toBe(buildReviewNotes(fullProfile()));
});

test('review_notes_set creates the review information when the version has none', async () => {
  const s = setup((w) => { rejected(w); delete w.reviewDetails.v12; });
  const r = text(await s.run('review_notes_set'));
  expect(r.wrote).toEqual(['review notes', 'contact', 'sign-in details']);
  expect(s.w.reviewDetails.v12!.attributes.contactEmail).toBe('review@example.com');
});

test('review_resubmit previews, then sends the same build back to review', async () => {
  const s = setup();
  const p = text(await s.run('review_resubmit'));
  expect(p.preview).toMatchObject({ resubmits: 'Lettra 1.2 to App Review', build: 'the same build (42)' });
  expect(s.w.reviewSubmissions[0]!.attributes.state).toBe('UNRESOLVED_ISSUES');
  const r = text(await s.run('review_resubmit', { confirm: p.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(r).toMatchObject({ resubmitted: 'Lettra 1.2', build: '42', state: 'waiting for review' });
  expect(s.fake.bodies['review_submissions_update_instance']![0].data.attributes).toEqual({ submitted: true });
});

test('review_resubmit with newBuild swaps in the newest build of that version first', async () => {
  const s = setup((w) => {
    rejected(w);
    w.builds.unshift(res('builds', 'b43', { version: '43', processingState: 'VALID', expired: false, uploadedDate: '2026-12-03T10:00:00Z', usesNonExemptEncryption: false }, { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p12' } } }));
  });
  const p = text(await s.run('review_resubmit', { newBuild: true }));
  expect(p.preview.build).toBe('new build 43, replacing build 42');
  await s.run('review_resubmit', { newBuild: true, confirm: p.confirm });
  expect(s.fake.problems).toEqual([]);
  expect(s.w.versionBuild.v12).toBe('b43');
  expect(s.w.reviewSubmissions[0]!.attributes.state).toBe('WAITING_FOR_REVIEW');
});

test('review_resubmit with newBuild finds builds numbered 1.2.0 for version 1.2', async () => {
  const s = setup((w) => {
    rejected(w);
    w.preReleaseVersions[0]!.attributes.version = '1.2.0';
    w.builds.unshift(res('builds', 'b43', { version: '43', processingState: 'VALID', expired: false, uploadedDate: '2026-12-03T10:00:00Z', usesNonExemptEncryption: false }, { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p12' } } }));
  });
  const p = text(await s.run('review_resubmit', { newBuild: true }));
  expect(s.fake.problems).toEqual([]);
  expect(p.preview.build).toBe('new build 43, replacing build 42');
});

test('review_resubmit explains when there is nothing to resubmit or no newer build', async () => {
  expect(raw(await setup(() => {}).run('review_resubmit'))).toBe('Lettra has no rejected submission waiting. To submit a version, use ship.');
  expect(raw(await setup().run('review_resubmit', { newBuild: true }))).toBe(
    'There is no processed build of 1.2 newer than build 42. Upload the fixed build and wait for it to process (build_status), then try again.',
  );
});

test('review_resubmit does not swap in a build newer than the one previewed', async () => {
  const build = (id: string, n: string, at: string) => res('builds', id, { version: n, processingState: 'VALID', expired: false, uploadedDate: at, usesNonExemptEncryption: false }, { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p12' } } });
  const s = setup((w) => { rejected(w); w.builds.unshift(build('b43', '43', '2026-12-03T10:00:00Z')); });
  const p = text(await s.run('review_resubmit', { newBuild: true }));
  expect(p.preview.build).toBe('new build 43, replacing build 42');
  s.w.builds.unshift(build('b44', '44', '2026-12-03T11:00:00Z'));
  const r = text(await s.run('review_resubmit', { newBuild: true, confirm: p.confirm }));
  expect(r.changed).toContain('has changed since the preview');
  expect(r.preview.build).toBe('new build 44, replacing build 42');
  expect(s.w.versionBuild.v12).toBe('b42');
  expect(s.w.reviewSubmissions[0]!.attributes.state).toBe('UNRESOLVED_ISSUES');
});

// --- A screen recording for App Review ----------------------------------------------------------

const RECORDING_ASKED = `Guideline 2.1 - Information Needed

To continue the review, we need a screen recording captured on a physical device that shows the purchase flow from start to finish.`;

test('review_reply_prepare notices when Apple asks for a recording and says how to make and deliver one', async () => {
  const s = setup();
  const r = text(await s.run('review_reply_prepare', { message: RECORDING_ASKED }));
  expect(r.recording).toMatchObject({ asked: true, madeBy: 'the developer: appforge cannot record the app' });
  const how = r.recording.how.join(' ');
  expect(how).toContain('real device');
  expect(how).toContain('Do not type a password on camera');
  expect(how).toContain('review_attachment_add');
  expect(text(await s.run('review_reply_prepare', { message: MESSAGE })).recording).toBeUndefined();
});

const recordingFile = () => {
  const file = join(tempDir(), 'recording.mp4');
  writeFileSync(file, Buffer.from('not really a video, but 32 bytes'));
  return file;
};

test('review_attachment_add attaches a file to the App Review information of the version that is open', async () => {
  const s = setup();
  const r = text(await s.run('review_attachment_add', { file: recordingFile() }));
  expect(s.fake.problems).toEqual([]);
  expect(r).toEqual({
    attached: 'recording.mp4',
    bytes: 32,
    to: 'App Review information of version 1.2',
    state: 'COMPLETE',
    attachments: ['recording.mp4'],
    next: 'Say in your reply or in the review notes that it is attached, so the reviewer looks for it. Then review_resubmit.',
  });
  expect(s.w.reviewAttachments.rd12!.map((a) => a.attributes.fileName)).toEqual(['recording.mp4']);
});

test('review_attachment_add says why it cannot attach: no open version, no review information, or the name is taken', async () => {
  const file = recordingFile();
  const live = setup(() => {});
  expect(raw(await live.run('review_attachment_add', { file }))).toBe(
    'Lettra has no version open for editing, and the App Review information can only be changed while one is. If Apple is waiting for a reply, attach the file to the reply in App Store Connect instead.',
  );
  const bare = setup((w) => { rejected(w); delete w.reviewDetails.v12; });
  expect(raw(await bare.run('review_attachment_add', { file }))).toBe(
    'Version 1.2 has no App Review information yet. Run review_notes_set first, then attach the file.',
  );
  const taken = setup((w) => { rejected(w); w.reviewAttachments.rd12 = [res('appStoreReviewAttachments', 'att7', { fileName: 'recording.mp4', fileSize: 10 })]; });
  expect(raw(await taken.run('review_attachment_add', { file }))).toBe(
    'recording.mp4 is already attached to the App Review information of version 1.2. Rename the file, or remove the old one first with asc_call and app_store_review_attachments_delete_instance (id att7).',
  );
  expect(taken.fake.calls.every((c) => c.method === 'GET')).toBe(true);
});
