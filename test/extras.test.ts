import { clearTokens } from '../src/core/jwt.js';
import { listingTools } from '../src/jobs/listing.js';
import { releaseTools } from '../src/jobs/release.js';
import { reviewTools } from '../src/jobs/review.js';
import { submitItemsTools } from '../src/jobs/submit-items.js';
import { shipTools } from '../src/jobs/ship.js';
import '../src/jobs/testflight.js';
import { ctxWith, raw, text } from './helpers/ctx.js';
import { fullProfile, projectWith, withContact } from './helpers/profile.js';
import { res, type SpecHandler } from './helpers/spec-fake.js';
import { defaultWorld, worldFake, type World } from './helpers/world.js';

const tool = (n: string) => [...releaseTools, ...shipTools, ...listingTools, ...submitItemsTools, ...reviewTools].find((t) => t.name === n)!;
beforeEach(() => clearTokens());

function setup(tweak?: (w: World) => void, over: (w: World) => Record<string, SpecHandler> = () => ({})) {
  const w = defaultWorld();
  tweak?.(w);
  const fake = worldFake(w, over(w));
  const c = ctxWith(fake);
  withContact(c.deps);
  const dir = projectWith(fullProfile());
  const run = async (name: string, args: Record<string, unknown> = {}) => tool(name).run({ projectDir: dir, ...args }, c);
  /** Everything up to the point where only the submission is left. */
  const prepare = async () => {
    await run('release_prepare');
    w.localizations[w.versions.find((v) => v.attributes.versionString === '1.2')!.id]![0]!.attributes.whatsNew = 'New hints.';
    await run('release_prepare', { privacyUpdated: true });
  };
  const itemKinds = () => w.submissionItems[w.reviewSubmissions[0]!.id]!.map((i) => Object.keys(i.relationships as object)[0]);
  return { w, fake, c, dir, run, prepare, itemKinds };
}

const versionsOf = (...ids: string[]) => ({ versions: { data: ids.map((id) => ({ type: 'x', id })) } });

/** A leaderboard and an achievement waiting to be submitted, an achievement that is live, and an archived one. */
function gameCenter(w: World) {
  w.gameCenterOn = true;
  w.gameCenter = {
    leaderboards: [res('gameCenterLeaderboards', 'lb1', { referenceName: 'Daily', vendorIdentifier: 'com.example.lettra.daily', archived: false }, versionsOf('lbv1'))],
    achievements: [
      res('gameCenterAchievements', 'a1', { referenceName: 'First Word', vendorIdentifier: 'com.example.lettra.first', archived: false }, versionsOf('av1')),
      res('gameCenterAchievements', 'a2', { referenceName: 'Streak', vendorIdentifier: 'com.example.lettra.streak', archived: false }, versionsOf('av2old', 'av2')),
      res('gameCenterAchievements', 'a3', { referenceName: 'Gone', vendorIdentifier: 'com.example.lettra.gone', archived: true }, versionsOf('av3')),
    ],
    leaderboardSets: [],
    activities: [],
    challenges: [],
    versions: [
      res('gameCenterLeaderboardVersions', 'lbv1', { version: 1, state: 'PREPARE_FOR_SUBMISSION' }),
      res('gameCenterAchievementVersions', 'av1', { version: 1, state: 'PREPARE_FOR_SUBMISSION' }),
      res('gameCenterAchievementVersions', 'av2old', { version: 1, state: 'REPLACED_WITH_NEW_VERSION' }),
      res('gameCenterAchievementVersions', 'av2', { version: 2, state: 'LIVE' }),
      res('gameCenterAchievementVersions', 'av3', { version: 1, state: 'PREPARE_FOR_SUBMISSION' }),
    ],
  };
}
const READY = ['Leaderboard: Daily (com.example.lettra.daily)', 'Achievement: First Word (com.example.lettra.first)'];

function subscription(w: World) {
  w.subscriptionGroups = [res('subscriptionGroups', 'g1', { referenceName: 'Pro' })];
  w.subscriptions = { g1: [res('subscriptions', 'sub1', { name: 'Pro Monthly', productId: 'pro.monthly', state: 'READY_TO_SUBMIT' })] };
  w.groupVersions = { g1: [res('subscriptionGroupVersions', 'gv1', { version: 1, state: 'PREPARE_FOR_SUBMISSION' })] };
}

test('Game Center items waiting to be submitted go to App Review with the version', async () => {
  const s = setup(gameCenter);
  await s.prepare();
  const check = text(await s.run('release_check'));
  expect(check.notes).toContain(`Game Center items that go to App Review with this version (2): ${READY.join('; ')}.`);
  expect(check.needsYou).toEqual([]);
  const r = text(await s.run('ship', { to: 'app-store', privacyUpdated: true }));
  expect(r.submit.preview.alsoSubmits).toEqual(READY);
  const done = text(await s.run('release_submit', { confirm: r.submit.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done.alsoSubmitted).toEqual(READY);
  expect(s.itemKinds()).toEqual(['appStoreVersion', 'gameCenterLeaderboardVersion', 'gameCenterAchievementVersion']);
  expect(s.w.gameCenter!.versions.map((v) => v.attributes.state)).toEqual(['WAITING_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'REPLACED_WITH_NEW_VERSION', 'LIVE', 'PREPARE_FOR_SUBMISSION']);
});

test('skipGameCenter sends the version without them and says what was left out', async () => {
  const s = setup(gameCenter);
  await s.prepare();
  const p = text(await s.run('release_submit', { skipGameCenter: true }));
  expect(p.preview.alsoSubmits).toEqual([]);
  expect(p.preview.notSubmitted).toEqual(READY);
  await s.run('release_submit', { skipGameCenter: true, confirm: p.confirm });
  expect(s.itemKinds()).toEqual(['appStoreVersion']);
});

test('Game Center switched off on the version is raised, without holding the submission back', async () => {
  const s = setup((w) => { gameCenter(w); w.gameCenterOn = false; });
  await s.prepare();
  const check = text(await s.run('release_check'));
  expect(check.needsYou).toEqual([{
    what: 'Game Center is switched off for version 1.2, and 2 Game Center items are waiting to be submitted',
    how: 'If this build uses them, switch Game Center on for the version in App Store Connect (on the version page, under Game Center). If it does not, submit with skipGameCenter: true.',
    holdsSubmit: false,
  }]);
  expect(check.ready).toBe(true);
});

test('a Game Center item Apple refuses stops the submission and says how to go on', async () => {
  const s = setup(gameCenter, (w) => ({
    review_submission_items_create_instance: (r) => {
      if (r.body.data.relationships.gameCenterAchievementVersion) {
        return { status: 409, body: { errors: [{ status: '409', code: 'STATE_ERROR', detail: 'The achievement has no image.' }] } };
      }
      const item = res('reviewSubmissionItems', `item${w.nextId++}`, { state: 'READY_FOR_REVIEW' }, Object.fromEntries(Object.entries(r.body.data.relationships).filter(([k]) => k !== 'reviewSubmission')));
      w.submissionItems[r.body.data.relationships.reviewSubmission.data.id]!.push(item);
      return { data: item };
    },
  }));
  await s.prepare();
  const p = text(await s.run('release_submit'));
  const failed = raw(await s.run('release_submit', { confirm: p.confirm }));
  expect(failed).toContain('Could not add Achievement: First Word (com.example.lettra.first) to the submission, so nothing was submitted');
  expect(failed).toContain('The achievement has no image.');
  expect(failed).toContain('skipGameCenter: true');
  expect(s.w.reviewSubmissions[0]!.attributes.state).toBe('READY_FOR_REVIEW');
});

test('an app without Game Center is asked about it once and nothing else', async () => {
  const s = setup();
  await s.prepare();
  const before = s.fake.ops.length;
  const check = text(await s.run('release_check'));
  expect(check.notes.join(' ')).not.toContain('Game Center');
  const asked = s.fake.ops.slice(before).filter((op) => op.includes('game_center'));
  expect(asked).toEqual(['apps_game_center_detail_get_to_one_related']);
});

test('a subscription goes to App Review together with the first version of its group', async () => {
  const s = setup(subscription);
  await s.prepare();
  const p = text(await s.run('release_submit'));
  expect(p.preview.alsoSubmits).toEqual(['Subscription: Pro Monthly (pro.monthly)', 'Subscription group: Pro']);
  const done = text(await s.run('release_submit', { confirm: p.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done.alsoSubmitted).toEqual(['Subscription: Pro Monthly (pro.monthly)', 'Subscription group: Pro']);
  expect(s.itemKinds()).toEqual(['appStoreVersion', 'subscriptionVersion', 'subscriptionGroupVersion']);
});

test('a group whose version is already approved is left alone, and skipPurchases leaves the group out too', async () => {
  let s = setup((w) => { subscription(w); w.groupVersions.g1![0]!.attributes.state = 'APPROVED'; });
  await s.prepare();
  let p = text(await s.run('release_submit'));
  expect(p.preview.alsoSubmits).toEqual(['Subscription: Pro Monthly (pro.monthly)']);

  s = setup(subscription);
  await s.prepare();
  p = text(await s.run('release_submit', { skipPurchases: true }));
  expect(p.preview.notSubmitted).toEqual(['Subscription: Pro Monthly (pro.monthly)', 'Subscription group: Pro']);
  await s.run('release_submit', { skipPurchases: true, confirm: p.confirm });
  expect(s.itemKinds()).toEqual(['appStoreVersion']);
});

test('a group Apple put into the submission by itself is not added a second time', async () => {
  const s = setup(subscription, (w) => ({
    review_submission_items_create_instance: (r) => {
      const rel = Object.fromEntries(Object.entries(r.body.data.relationships).filter(([k]) => k !== 'reviewSubmission'));
      const list = w.submissionItems[r.body.data.relationships.reviewSubmission.data.id]!;
      if (rel.subscriptionGroupVersion) return { status: 409, body: { errors: [{ status: '409', code: 'ENTITY_ERROR.RELATIONSHIP.INVALID', detail: 'Already in a submission.' }] } };
      list.push(res('reviewSubmissionItems', `item${w.nextId++}`, { state: 'READY_FOR_REVIEW' }, rel));
      if (rel.subscriptionVersion) {
        list.push(res('reviewSubmissionItems', `item${w.nextId++}`, { state: 'READY_FOR_REVIEW' }, { subscriptionGroupVersion: { data: { type: 'subscriptionGroupVersions', id: 'gv1' } } }));
      }
      return { data: list.at(-1) };
    },
  }));
  await s.prepare();
  const p = text(await s.run('release_submit'));
  const done = text(await s.run('release_submit', { confirm: p.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done.state).toBe('WAITING_FOR_REVIEW');
  expect(s.itemKinds()).toEqual(['appStoreVersion', 'subscriptionVersion', 'subscriptionGroupVersion']);
});

test('app_overview lists Game Center items with their states, and leaves the section out for an app without them', async () => {
  const s = setup(gameCenter);
  const r = text(await s.run('app_overview'));
  expect(s.fake.problems).toEqual([]);
  expect(r.gameCenter).toEqual([
    { kind: 'Leaderboard', name: 'Daily', id: 'com.example.lettra.daily', state: 'prepare for submission' },
    { kind: 'Achievement', name: 'First Word', id: 'com.example.lettra.first', state: 'prepare for submission' },
    { kind: 'Achievement', name: 'Streak', id: 'com.example.lettra.streak', state: 'live' },
  ]);
  expect(text(await setup().run('app_overview')).gameCenter).toBeUndefined();
});

// --- Sending things to App Review without an app version -----------------------------------

function pagesAndTests(w: World) {
  w.customPages = [res('appCustomProductPages', 'page1', { name: 'Summer', visible: true }), res('appCustomProductPages', 'page2', { name: 'Teachers', visible: true })];
  w.customPageVersions = {
    page1: [res('appCustomProductPageVersions', 'pv1', { version: '1', state: 'PREPARE_FOR_SUBMISSION' })],
    page2: [res('appCustomProductPageVersions', 'pv2', { version: '1', state: 'APPROVED' })],
  };
  w.experiments = [
    res('appStoreVersionExperiments', 'exp1', { name: 'Icon test', state: 'PREPARE_FOR_SUBMISSION', reviewRequired: true }),
    res('appStoreVersionExperiments', 'exp2', { name: 'Old test', state: 'COMPLETED', reviewRequired: true }),
  ];
}
const everything = (w: World) => {
  gameCenter(w);
  pagesAndTests(w);
  w.iaps = [res('inAppPurchases', 'iap1', { name: 'Hints Pack', productId: 'hints.pack', state: 'READY_TO_SUBMIT' })];
};
const WAITING = ['In-app purchase: Hints Pack (hints.pack)', ...READY, 'Custom product page: Summer', 'Product page test: Icon test'];

test('review_submit_items previews everything that is waiting and sends it in one submission, without a version', async () => {
  const s = setup(everything);
  const p = text(await s.run('review_submit_items'));
  expect(p.needsConfirm).toBe(true);
  expect(p.preview).toEqual({ app: 'Lettra', submits: WAITING, appVersion: 'None goes with these. To submit a version, use ship or release_submit.' });
  expect(s.fake.calls.every((c) => c.method === 'GET')).toBe(true);
  const done = text(await s.run('review_submit_items', { confirm: p.confirm }));
  expect(s.fake.problems).toEqual([]);
  expect(done).toMatchObject({ submitted: WAITING, state: 'WAITING_FOR_REVIEW' });
  expect(s.itemKinds()).toEqual([
    'inAppPurchaseVersion', 'gameCenterLeaderboardVersion', 'gameCenterAchievementVersion', 'appCustomProductPageVersion', 'appStoreVersionExperimentV2',
  ]);
  expect(s.w.customPageVersions.page1![0]!.attributes.state).toBe('WAITING_FOR_REVIEW');
});

test('kinds and only narrow it down, and a name that matches nothing lists what is waiting', async () => {
  const s = setup(everything);
  expect(text(await s.run('review_submit_items', { kinds: ['gameCenter'] })).preview.submits).toEqual(READY);
  expect(text(await s.run('review_submit_items', { only: ['summer', 'com.example.lettra.daily'] })).preview.submits).toEqual([
    'Leaderboard: Daily (com.example.lettra.daily)', 'Custom product page: Summer',
  ]);
  expect(raw(await s.run('review_submit_items', { only: ['Winter'] }))).toBe(
    `Nothing waiting to be submitted is called Winter. Waiting: ${WAITING.join('; ')}.`,
  );
});

test('says so when nothing is waiting, and names a test that needs no review', async () => {
  expect(raw(await setup().run('review_submit_items'))).toBe('Lettra has nothing waiting to be sent to App Review apart from app versions, which go with ship or release_submit.');
  const s = setup((w) => { w.experiments = [res('appStoreVersionExperiments', 'exp1', { name: 'Icon test', state: 'PREPARE_FOR_SUBMISSION', reviewRequired: false })]; });
  expect(raw(await s.run('review_submit_items'))).toBe(
    'Lettra has nothing waiting to be sent to App Review apart from app versions, which go with ship or release_submit. The product page test Icon test needs no review: start it with asc_call and app_store_version_experiments_v2_update_instance (started: true).',
  );
});

test('refuses while an unsent submission holds an app version, so a version is never sent by surprise', async () => {
  const s = setup((w) => {
    everything(w);
    w.reviewSubmissions.push(res('reviewSubmissions', 'sub5', { platform: 'IOS', state: 'READY_FOR_REVIEW' }));
    w.submissionItems.sub5 = [res('reviewSubmissionItems', 'i5', { state: 'READY_FOR_REVIEW' }, { appStoreVersion: { data: { type: 'appStoreVersions', id: 'v11' } } })];
  });
  expect(raw(await s.run('review_submit_items'))).toBe(
    'Lettra has a submission that was put together and not sent, and it holds an app version. Send it with release_submit, which takes purchases and Game Center items along, or withdraw it with release_cancel. Then run this again for what is left.',
  );
});

test('an item Apple refuses stops it: the message says what was added, and nothing is sent', async () => {
  const s = setup(everything, (w) => ({
    review_submission_items_create_instance: (r) => {
      if (r.body.data.relationships.appCustomProductPageVersion) {
        return { status: 409, body: { errors: [{ status: '409', code: 'STATE_ERROR', detail: 'The page has no screenshots.' }] } };
      }
      const item = res('reviewSubmissionItems', `item${w.nextId++}`, { state: 'READY_FOR_REVIEW' }, Object.fromEntries(Object.entries(r.body.data.relationships).filter(([k]) => k !== 'reviewSubmission')));
      w.submissionItems[r.body.data.relationships.reviewSubmission.data.id]!.push(item);
      return { data: item };
    },
  }));
  const p = text(await s.run('review_submit_items'));
  const failed = raw(await s.run('review_submit_items', { confirm: p.confirm }));
  expect(failed).toContain('Could not add Custom product page: Summer to the submission, so nothing was sent');
  expect(failed).toContain('The page has no screenshots.');
  expect(failed).toContain(`Added before that: ${WAITING.slice(0, 3).join('; ')}.`);
  expect(s.w.reviewSubmissions[0]!.attributes.state).toBe('READY_FOR_REVIEW');
});

const LEFT_BEHIND =
  '2 Game Center items have never been sent to App Review, and no version is being prepared that would take them along: Leaderboard: Daily (com.example.lettra.daily); Achievement: First Word (com.example.lettra.first). They are not live until Apple approves them. Send them with review_submit_items.';

test('release_status and review_status point out Game Center items that were left out of a submission', async () => {
  const inReview = (w: World) => {
    gameCenter(w);
    w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'IN_REVIEW', platform: 'IOS' }));
  };
  const s = setup(inReview);
  expect(text(await s.run('release_status')).next).toEqual([LEFT_BEHIND]);
  expect(text(await tool('review_status').run({}, s.c)).needsAttention).toEqual([`Lettra: ${LEFT_BEHIND}`]);
  expect(s.fake.problems).toEqual([]);

  // While a version is being prepared, the release check already covers them.
  const preparing = setup((w) => {
    gameCenter(w);
    w.versions.push(res('appStoreVersions', 'v12', { versionString: '1.2', appVersionState: 'PREPARE_FOR_SUBMISSION', platform: 'IOS' }));
  });
  expect(text(await preparing.run('release_status')).next).toEqual([]);
});

// --- What Apple does when no version has been approved yet ------------------------------------

const onlyInReview = (w: World) => {
  gameCenter(w);
  w.versions = [res('appStoreVersions', 'v10', { versionString: '1.0', appVersionState: 'IN_REVIEW', platform: 'IOS' })];
};

test('refuses before putting a submission together when no version has been approved yet', async () => {
  const s = setup(onlyInReview);
  expect(raw(await s.run('review_submit_items'))).toBe(
    `Apple takes these on their own only after a version of Lettra has been approved, and none has been yet. Version 1.0 is in review: run this again once Apple approves it. To send them with the version instead, withdraw it with release_cancel and submit it again with release_submit, which takes purchases and Game Center items along; that starts the review over. Waiting: ${READY.join('; ')}.`,
  );
  expect(s.fake.calls.every((c) => c.method === 'GET')).toBe(true);
});

test('a submission Apple did not take is said to be left unsent, and the next run sends it', async () => {
  let refused = false;
  const s = setup(gameCenter, (w) => ({
    review_submissions_update_instance: (r) => {
      if (!refused) {
        refused = true;
        return { status: 409, body: { errors: [{ status: '409', code: 'ENTITY_ERROR.RELATIONSHIP.REQUIRED', detail: 'An approved version is required.' }] } };
      }
      const sub = w.reviewSubmissions.find((x) => x.id === r.pathParams.id)!;
      sub.attributes.state = 'WAITING_FOR_REVIEW';
      return { data: sub };
    },
  }));
  let p = text(await s.run('review_submit_items'));
  const failed = raw(await s.run('review_submit_items', { confirm: p.confirm }));
  expect(failed).toContain('Apple did not take the submission: ');
  expect(failed).toContain('An approved version is required.');
  expect(failed).toContain(`It is still in App Store Connect, unsent, and holds: ${READY.join('; ')}. Once that is sorted out, run this again to send it.`);
  // Apple marks what is in an unsent submission as ready for review.
  expect(s.w.gameCenter!.versions.slice(0, 2).map((v) => v.attributes.state)).toEqual(['READY_FOR_REVIEW', 'READY_FOR_REVIEW']);

  p = text(await s.run('review_submit_items'));
  expect(p.preview.submits).toEqual(READY);
  const done = text(await s.run('review_submit_items', { confirm: p.confirm }));
  expect(done).toMatchObject({ submitted: READY, state: 'WAITING_FOR_REVIEW' });
  expect(s.w.reviewSubmissions).toHaveLength(1);
  expect(s.itemKinds()).toEqual(['gameCenterLeaderboardVersion', 'gameCenterAchievementVersion']);
  expect(s.fake.problems).toEqual([]);
});

test('the reminder says to wait when no version has been approved, and counts items sitting in an unsent submission', async () => {
  const s = setup((w) => {
    onlyInReview(w);
    w.gameCenter!.versions[0]!.attributes.state = 'READY_FOR_REVIEW';
  });
  expect(text(await s.run('release_status')).next).toEqual([
    LEFT_BEHIND.replace(
      'Send them with review_submit_items.',
      'Apple takes them on their own only after a version of the app has been approved, so send them with review_submit_items once one has.',
    ),
  ]);
});
