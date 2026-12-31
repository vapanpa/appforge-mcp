import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../src/core/config.js';
import { clearTokens } from '../src/core/jwt.js';
import { shipTools } from '../src/jobs/ship.js';
import { testflightTools } from '../src/jobs/testflight.js';
import { getTesters } from '../src/profile/private.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { tempDir } from './helpers/deps.js';
import { fullProfile, projectWith, withContact } from './helpers/profile.js';
import { res } from './helpers/spec-fake.js';
import { defaultWorld, worldFake, type World } from './helpers/world.js';

const tool = (n: string) => [...testflightTools, ...shipTools].find((t) => t.name === n)!;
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
  const run = (name: string, args: Record<string, unknown> = {}) => tool(name).run({ projectDir: dir, ...args }, c);
  return { w, fake, c, dir, run };
}
const FRIENDS = [{ email: 'ada@example.com', firstName: 'Ada', lastName: 'L' }, { email: 'bo@example.com' }];
const GROUP = 'Friends and Family';

test('ship to friends and family: prepares everything, then one confirm invites them', async () => {
  const s = setup();
  const r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS }));
  expect(s.fake.problems).toEqual([]);
  expect(r).toMatchObject({ app: 'Lettra (com.example.lettra)', to: 'testflight-private', version: '1.2', build: '42', group: GROUP, blocked: [], needsYou: [] });
  expect(r.done).toEqual([
    'Answered export compliance on build 42: does not use non-exempt encryption',
    'Filled in the TestFlight test information: feedback email, description',
    'Set "What to Test" on build 42',
    'Filled in the beta review information: contact, sign-in details',
    `Created the test group "${GROUP}"`,
  ]);
  expect(s.w.betaAppLocalizations[0]!.attributes).toMatchObject({ locale: 'en-GB', feedbackEmail: 'feedback@example.com', description: 'Lettra is a daily word game. Players guess a hidden word in six tries.' });
  expect(s.w.betaBuildLocalizations.b42![0]!.attributes).toMatchObject({ locale: 'en-GB', whatsNew: "Play today's puzzle and share your result." });
  expect(s.w.betaReviewDetail.attributes).toMatchObject({ contactEmail: 'review@example.com', demoAccountRequired: false });
  expect(s.w.betaGroups[0]!.attributes).toMatchObject({ name: GROUP, isInternalGroup: false, publicLinkEnabled: false });
  expect(s.w.testers).toEqual([]);
  expect(r.invite).toMatchObject({ tool: 'testflight_private', arguments: { projectDir: s.dir, testers: FRIENDS } });
  expect(r.invite.preview.does).toEqual([
    `Add build 42 (1.2) to "${GROUP}"`,
    'Submit build 42 for beta review (Apple reviews the first build of each version, usually within a day)',
    'Invite 2 people by email: ada@example.com, bo@example.com',
  ]);

  const done = text(await s.run('testflight_private', { testers: FRIENDS, confirm: r.invite.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done.done).toEqual(r.invite.preview.does.map((d: string) => d.replace(/^Add /, 'Added ').replace(/^Submit /, 'Submitted ').replace(/^Invite /, 'Invited ')));
  expect(s.w.groupBuilds[s.w.betaGroups[0]!.id]).toEqual(['b42']);
  expect(s.w.betaSubmissions.b42).toBeTruthy();
  expect(s.w.groupTesters[s.w.betaGroups[0]!.id]!.map((t) => t.attributes.email)).toEqual(['ada@example.com', 'bo@example.com']);
  expect(s.w.testers[0]!.attributes).toMatchObject({ firstName: 'Ada', lastName: 'L' });
  expect(getTesters(loadConfig(s.c.deps), 'com.example.lettra', GROUP)).toEqual(FRIENDS);
  expect(done.betaReview).toBe('waiting for beta review');
});

test('the next build goes to the remembered people without naming them again', async () => {
  const s = setup();
  const first = text(await s.run('testflight_private', { testers: FRIENDS }));
  await s.run('testflight_private', { testers: FRIENDS, confirm: first.confirm });
  s.w.builds.unshift(res('builds', 'b43', { version: '43', processingState: 'VALID', expired: false, uploadedDate: '2026-12-03T10:00:00Z', usesNonExemptEncryption: false }, { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p12' } } }));
  s.w.betaDetails.b43 = res('buildBetaDetails', 'b43', { externalBuildState: 'READY_FOR_BETA_SUBMISSION' });
  const r = text(await s.run('ship', { to: 'testflight-private' }));
  expect(r.done).toEqual(['Set "What to Test" on build 43']);
  expect(r.invite.preview.does).toEqual([
    `Add build 43 (1.2) to "${GROUP}"`,
    'Submit build 43 for beta review (Apple reviews the first build of each version, usually within a day)',
  ]);
  expect(r.invite.preview.alreadyInvited).toBe(2);
});

test('with nobody to invite it asks who', async () => {
  const s = setup();
  const r = text(await s.run('ship', { to: 'testflight-private' }));
  expect(r.needsYou).toEqual([{ what: 'Who to invite', how: 'Pass testers: [{ "email": ..., "firstName": ..., "lastName": ... }]. They are remembered on this computer for the next build.', holdsSubmit: true }]);
  expect(r.invite).toBeUndefined();
  expect(raw(await s.run('testflight_private'))).toContain('Not ready: Who to invite');
});

test('ship to a public link: turns the link on with a limit and returns it', async () => {
  const s = setup();
  const r = text(await s.run('ship', { to: 'testflight-public', publicLinkLimit: 100 }));
  expect(r.group).toBe('Public Testers');
  expect(r.publish.preview.does).toEqual([
    'Add build 42 (1.2) to "Public Testers"',
    'Submit build 42 for beta review (Apple reviews the first build of each version, usually within a day)',
    'Turn on the public link, limited to 100 testers',
  ]);
  expect(r.publish.arguments).toEqual({ projectDir: s.dir, limit: 100 });
  const done = text(await s.run('testflight_public', { limit: 100, confirm: r.publish.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done.publicLink).toBe('https://testflight.apple.com/join/AbCd1234');
  expect(done.note).toContain('after Apple approves');
  expect(s.w.betaGroups[0]!.attributes).toMatchObject({ publicLinkEnabled: true, publicLinkLimitEnabled: true, publicLinkLimit: 100 });
  // Asking again changes nothing and still gives the link.
  const again = text(await s.run('ship', { to: 'testflight-public', publicLinkLimit: 100 }));
  expect(again.publish).toBeUndefined();
  expect(again.publicLink).toBe('https://testflight.apple.com/join/AbCd1234');
  expect(again.next).toContain('Nothing left to do');
});

test('holds back for missing test notes, an unconfirmed sign-in answer, and a rejected build', async () => {
  let s = setup({ testflight: { whatToTest: '' } });
  let r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS }));
  expect(r.needsYou.map((n: any) => n.what)).toEqual(['What testers should try']);
  expect(r.invite).toBeUndefined();

  s = setup({ confirmed: {} });
  r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS }));
  expect(r.needsYou.map((n: any) => n.what)).toEqual(['The profile\'s "Sign-in" facts are not confirmed', 'The profile\'s "Export compliance" facts are not confirmed']);
  expect(s.w.builds[0]!.attributes.usesNonExemptEncryption).toBeUndefined();

  s = setup({}, (w) => { w.betaDetails.b42!.attributes.externalBuildState = 'BETA_REJECTED'; w.builds[0]!.attributes.usesNonExemptEncryption = false; });
  r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS }));
  expect(r.blocked).toEqual(['Build 42 was rejected in beta review. Fix the issue Apple describes in App Store Connect and upload a new build.']);

  s = setup({}, (w) => { w.builds[0]!.attributes.processingState = 'PROCESSING'; });
  r = text(await s.run('ship', { to: 'testflight-public' }));
  expect(r.blocked).toEqual(['Build 42 (1.2) is still processing. Wait for it with build_status (waitMinutes), then run this again.']);
});

test('testflight_status shows builds, groups, tester counts and the public link', async () => {
  const s = setup();
  const p = text(await s.run('testflight_public'));
  await s.run('testflight_public', { confirm: p.confirm });
  const r = text(await s.run('testflight_status'));
  expect(s.fake.problems).toEqual([]);
  expect(r).toMatchObject({
    app: 'Lettra',
    builds: [
      { buildNumber: '42', version: '1.2', externalTesting: 'waiting for beta review' },
      { buildNumber: '41', version: '1.1', externalTesting: 'in beta testing' },
    ],
    groups: [{ name: 'Public Testers', kind: 'external', testers: 0, builds: ['42'], publicLink: 'https://testflight.apple.com/join/AbCd1234' }],
  });
});

test('testflight_add_testers and testflight_remove_testers change a group and the remembered list', async () => {
  const s = setup();
  const first = text(await s.run('testflight_private', { testers: FRIENDS }));
  await s.run('testflight_private', { testers: FRIENDS, confirm: first.confirm });
  const add = text(await s.run('testflight_add_testers', { group: GROUP, testers: [{ email: 'cy@example.com' }, { email: 'ADA@example.com' }] }));
  expect(add.preview).toEqual({ group: GROUP, invites: ['cy@example.com'], alreadyThere: ['ada@example.com'], note: 'TestFlight emails each new person an invitation.' });
  const added = text(await s.run('testflight_add_testers', { group: GROUP, testers: [{ email: 'cy@example.com' }, { email: 'ADA@example.com' }], confirm: add.confirm }));
  expect(added.invited).toEqual(['cy@example.com']);
  const gid = s.w.betaGroups[0]!.id;
  expect(s.w.groupTesters[gid]).toHaveLength(3);
  expect(getTesters(loadConfig(s.c.deps), 'com.example.lettra', GROUP).map((t) => t.email)).toEqual(['ada@example.com', 'bo@example.com', 'cy@example.com']);

  const rm = text(await s.run('testflight_remove_testers', { group: GROUP, emails: ['bo@example.com', 'nobody@example.com'] }));
  expect(rm.preview).toEqual({ group: GROUP, removes: ['bo@example.com'], notInGroup: ['nobody@example.com'], note: 'They lose access to the test builds.' });
  await s.run('testflight_remove_testers', { group: GROUP, emails: ['bo@example.com', 'nobody@example.com'], confirm: rm.confirm });
  expect(s.fake.problems).toEqual([]);
  expect(s.w.groupTesters[gid]!.map((t) => t.attributes.email)).toEqual(['ada@example.com', 'cy@example.com']);
  expect(getTesters(loadConfig(s.c.deps), 'com.example.lettra', GROUP).map((t) => t.email)).toEqual(['ada@example.com', 'cy@example.com']);
  expect(raw(await s.run('testflight_add_testers', { group: 'Nope', testers: [{ email: 'x@example.com' }] }))).toBe('Lettra has no test group called "Nope". Its groups: Friends and Family.');
});

test('testflight_notes_set writes what to test, from the profile or from text', async () => {
  const s = setup();
  let r = text(await s.run('testflight_notes_set'));
  expect(r).toEqual({ app: 'Lettra', build: '42', locale: 'en-GB', whatToTest: "Play today's puzzle and share your result." });
  r = text(await s.run('testflight_notes_set', { text: 'Try the new hints.' }));
  expect(s.fake.problems).toEqual([]);
  expect(s.w.betaBuildLocalizations.b42![0]!.attributes.whatsNew).toBe('Try the new hints.');
  expect(raw(await s.run('testflight_notes_set', { text: '**Try** it' }))).toContain('Contains markdown');
});

test('read-only mode blocks every TestFlight change', async () => {
  const s = setup({}, undefined, { APPFORGE_READ_ONLY: '1' });
  for (const [name, args] of [['testflight_private', { testers: FRIENDS }], ['testflight_public', {}], ['testflight_notes_set', {}], ['testflight_add_testers', { group: GROUP, testers: FRIENDS }], ['testflight_remove_testers', { group: GROUP, emails: ['a@example.com'] }], ['ship', { to: 'testflight-private' }]] as const) {
    expect(raw(await s.run(name, args))).toContain('Read-only mode is on');
  }
  expect((await s.run('testflight_status')).isError).toBeUndefined();
  expect(s.fake.calls.every((c) => c.method === 'GET')).toBe(true);
});

test('a newer build that appears after the preview is not sent on the old confirm', async () => {
  const s = setup();
  const r = text(await s.run('ship', { to: 'testflight-public' }));
  expect(r.publish.preview.build).toBe('42 (1.2)');
  s.w.builds.unshift(res('builds', 'b43', { version: '43', processingState: 'VALID', expired: false, uploadedDate: '2026-12-03T10:00:00Z', usesNonExemptEncryption: false }, { preReleaseVersion: { data: { type: 'preReleaseVersions', id: 'p12' } } }));
  s.w.betaDetails.b43 = res('buildBetaDetails', 'b43', { externalBuildState: 'READY_FOR_BETA_SUBMISSION' });
  const again = text(await s.run('testflight_public', { confirm: r.publish.confirm }));
  expect(again.changed).toContain('has changed since the preview');
  expect(again.preview.build).toBe('43 (1.2)');
  expect(s.w.groupBuilds[s.w.betaGroups[0]!.id]).toEqual([]);
  expect(s.w.betaSubmissions).toEqual({});
  expect(s.w.betaGroups[0]!.attributes.publicLinkEnabled).toBe(false);
});

test('a different demo account already in the beta review details is a question, not an overwrite', async () => {
  const world = (w: World) => { Object.assign(w.betaReviewDetail.attributes, { contactEmail: 'old@example.com', demoAccountRequired: true, demoAccountName: 'old@example.com', demoAccountPassword: 'old-pass' }); };
  const s = setup({ signIn: { required: true, demoUsername: 'new@example.com' } }, world);
  saveConfig(s.c.deps, { ...loadConfig(s.c.deps), demoPasswords: { 'com.example.lettra': 'new-pass' } });
  let r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS }));
  expect(r.needsYou.map((n: any) => n.what)).toEqual(['The beta review sign-in details in App Store Connect differ from the profile']);
  expect(r.needsYou[0]).toMatchObject({ appStoreConnect: { required: true, demoUsername: 'old@example.com' }, profile: { required: true, demoUsername: 'new@example.com' }, holdsSubmit: true });
  expect(r.invite).toBeUndefined();
  expect(s.w.betaReviewDetail.attributes.demoAccountName).toBe('old@example.com');
  r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS, overwrite: ['signIn'] }));
  expect(r.done).toContain('Filled in the beta review information: sign-in details');
  expect(s.w.betaReviewDetail.attributes).toMatchObject({ demoAccountName: 'new@example.com', demoAccountPassword: 'new-pass' });
  expect(r.invite).toBeTruthy();
});

test('when one invitation fails, the rest are remembered and invited on the next run', async () => {
  const w = defaultWorld();
  const three = [...FRIENDS, { email: 'cy@example.com' }];
  let failBo = true;
  const base = worldFake(w);
  const fake = worldFake(w, {
    beta_testers_create_instance: (r) => {
      if (failBo && r.body.data.attributes.email === 'bo@example.com') return { status: 409, body: { errors: [{ status: '409', code: 'ENTITY_ERROR', detail: 'Tester cannot be invited.' }] } };
      const t = res('betaTesters', `t-${r.body.data.attributes.email}`, { inviteType: 'EMAIL', state: 'INVITED', ...r.body.data.attributes });
      w.testers.push(t);
      for (const g of r.body.data.relationships.betaGroups.data) w.groupTesters[g.id]!.push(t);
      return { data: t };
    },
  });
  void base;
  const c = ctxWith(fake);
  withContact(c.deps);
  const dir = projectWith(fullProfile());
  const run = (name: string, args: Record<string, unknown> = {}) => tool(name).run({ projectDir: dir, ...args }, c);
  const p = text(await run('testflight_private', { testers: three }));
  const failed = raw(await run('testflight_private', { testers: three, confirm: p.confirm }));
  expect(failed).toContain('bo@example.com could not be invited');
  expect(failed).toContain('Invited before that: ada@example.com.');
  expect(failed).toContain('Not invited yet: bo@example.com, cy@example.com.');
  expect(failed).toContain('Already done:');
  expect(getTesters(loadConfig(c.deps), 'com.example.lettra', GROUP).map((t) => t.email)).toEqual(['ada@example.com', 'bo@example.com', 'cy@example.com']);

  failBo = false;
  const again = text(await run('ship', { to: 'testflight-private' }));
  expect(again.invite.preview.does).toEqual(['Invite 2 people by email: bo@example.com, cy@example.com']);
  await run('testflight_private', { confirm: again.invite.confirm });
  expect(w.groupTesters[w.betaGroups[0]!.id]!.map((t) => t.attributes.email)).toEqual(['ada@example.com', 'bo@example.com', 'cy@example.com']);
});

test('ship to TestFlight honours version, and offers the upload when there is no build', async () => {
  let s = setup();
  let r = text(await s.run('ship', { to: 'testflight-public', version: '1.1' }));
  expect(r).toMatchObject({ version: '1.1', build: '41' });
  expect(r.publish.preview.build).toBe('41 (1.1)');
  expect(r.publish.arguments).toEqual({ projectDir: s.dir, version: '1.1' });
  const done = text(await s.run('testflight_public', { version: '1.1', confirm: r.publish.confirm }));
  expect(done.build).toBe('41');
  expect(s.w.groupBuilds[s.w.betaGroups[0]!.id]).toEqual(['b41']);

  s = setup();
  r = text(await s.run('ship', { to: 'testflight-private', version: '9.9', testers: FRIENDS }));
  expect(r.blocked).toEqual(['There is no build of version 9.9 yet. Upload one (build_upload, EAS or Xcode), then run this again.']);

  s = setup({}, (w) => { w.builds = []; });
  const ipa = join(tempDir(), 'Lettra.ipa');
  writeFileSync(ipa, 'not really an ipa');
  r = text(await s.run('ship', { to: 'testflight-private', testers: FRIENDS, ipaPath: ipa }));
  // This stand-in file cannot be read as an .ipa, so the offer explains what build_upload needs.
  expect(r.upload).toEqual({ problem: 'I could not read the version and build number from Lettra.ipa. Pass version and buildNumber.' });
  expect(r.next).toContain('There is no build in App Store Connect');
});
