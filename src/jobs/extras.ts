/**
 * What App Review looks at besides an app version: purchases, subscription
 * groups, Game Center items, custom product pages and product page tests.
 * Each has versions of its own, and a version that has never been reviewed
 * goes nowhere until it is put into a submission.
 */
import { callOperation, listAll } from '../api/op.js';
import type { Deps } from '../core/deps.js';
import { APPROVED_STATES, EDITABLE_STATES, orNone, relatedId, type Resource, type VersionRef } from './lookup.js';
import type { Purchase } from './release-core.js';
import type { ReviewItem } from './submission.js';

export interface GameCenterItem {
  kind: 'Leaderboard' | 'Achievement' | 'Leaderboard set' | 'Activity' | 'Challenge';
  name: string;
  /** The identifier the app's code uses for it. */
  vendorId: string;
  /** Its newest version, and where that stands. */
  versionId: string;
  state: string;
  relationship: string;
  type: string;
}

/**
 * States in which a version has not been sent to App Review, or came back from
 * it unsent. READY_FOR_REVIEW is what Apple shows for something that sits in a
 * submission nobody has sent.
 */
export const NOT_SUBMITTED = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'DEVELOPER_REJECTED'];
/** The same for custom product pages and product page tests, which have no state for being withdrawn. */
const UNSENT_STATES = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW'];

const GAME_CENTER_KINDS: { kind: GameCenterItem['kind']; path: string; relationship: string; type: string }[] = [
  { kind: 'Leaderboard', path: 'game_center_leaderboards_v2', relationship: 'gameCenterLeaderboardVersion', type: 'gameCenterLeaderboardVersions' },
  { kind: 'Achievement', path: 'game_center_achievements_v2', relationship: 'gameCenterAchievementVersion', type: 'gameCenterAchievementVersions' },
  { kind: 'Leaderboard set', path: 'game_center_leaderboard_sets_v2', relationship: 'gameCenterLeaderboardSetVersion', type: 'gameCenterLeaderboardSetVersions' },
  { kind: 'Activity', path: 'game_center_activities', relationship: 'gameCenterActivityVersion', type: 'gameCenterActivityVersions' },
  { kind: 'Challenge', path: 'game_center_challenges', relationship: 'gameCenterChallengeVersion', type: 'gameCenterChallengeVersions' },
];

/** An app's Game Center items, each with its newest version. Undefined for an app that does not use Game Center. */
export async function listGameCenter(deps: Deps, appId: string): Promise<GameCenterItem[] | undefined> {
  const { body } = await callOperation(deps, 'apps_game_center_detail_get_to_one_related', {
    pathParams: { id: appId },
    query: { include: 'gameCenterGroup' },
  });
  const detail: Resource | null | undefined = body?.data;
  if (!detail) return undefined;
  // Apps that share their leaderboards and achievements keep them on the group.
  const groupId = relatedId(detail, 'gameCenterGroup');
  const owner = groupId ? { prefix: 'game_center_groups', id: groupId } : { prefix: 'game_center_details', id: detail.id };
  const items: GameCenterItem[] = [];
  for (const k of GAME_CENTER_KINDS) {
    const { data, included } = await listAll<Resource>(deps, `${owner.prefix}_${k.path}_get_to_many_related`, {
      pathParams: { id: owner.id },
      query: { include: 'versions', limit: 200 },
    }, 3);
    const versions = new Map((included as Resource[]).map((v) => [v.id, v]));
    for (const item of data) {
      if (item.attributes?.archived === true) continue;
      const linked = item.relationships?.versions?.data;
      const newest = (Array.isArray(linked) ? linked : [])
        .map((v) => versions.get(v.id))
        .filter((v): v is Resource => v !== undefined)
        .sort((a, b) => Number(b.attributes?.version ?? 0) - Number(a.attributes?.version ?? 0))[0];
      if (!newest) continue;
      items.push({
        kind: k.kind,
        name: String(item.attributes?.referenceName ?? ''),
        vendorId: String(item.attributes?.vendorIdentifier ?? ''),
        versionId: newest.id,
        state: String(newest.attributes?.state ?? ''),
        relationship: k.relationship,
        type: k.type,
      });
    }
  }
  return items;
}

export const gameCenterLabel = (i: GameCenterItem): string => `${i.kind}: ${i.name} (${i.vendorId})`;

/** The Game Center items that would go into a submission made now. */
export function readyGameCenter(items: GameCenterItem[] | undefined): ReviewItem[] {
  return (items ?? [])
    .filter((i) => NOT_SUBMITTED.includes(i.state))
    .map((i) => ({ label: gameCenterLabel(i), relationship: i.relationship, type: i.type, id: i.versionId, names: [i.name, i.vendorId] }));
}

/** Whether Game Center is switched on for a version; undefined when it was never set up on it. */
export async function gameCenterOnVersion(deps: Deps, versionId: string): Promise<boolean | undefined> {
  const found = await orNone(callOperation(deps, 'app_store_versions_game_center_app_version_get_to_one_related', { pathParams: { id: versionId } }));
  const enabled = found?.body?.data?.attributes?.enabled;
  return typeof enabled === 'boolean' ? enabled : undefined;
}

/** The versions of these subscription groups that have never been sent to App Review. */
export async function unsentGroupVersions(deps: Deps, groups: { id: string; name: string }[]): Promise<ReviewItem[]> {
  const items: ReviewItem[] = [];
  for (const group of groups) {
    const { data } = await listAll<Resource>(deps, 'subscription_groups_versions_get_to_many_related', {
      pathParams: { id: group.id },
      query: { 'filter[state]': NOT_SUBMITTED.join(','), limit: 10 },
    }, 1);
    for (const v of data) {
      items.push({ label: `Subscription group: ${group.name}`, relationship: 'subscriptionGroupVersion', type: 'subscriptionGroupVersions', id: v.id, names: [group.name] });
    }
  }
  return items;
}

/** The version of a purchase that a submission would carry. */
export async function purchaseVersion(deps: Deps, purchase: Purchase): Promise<ReviewItem> {
  const iap = purchase.kind === 'iap';
  const versions = await listAll<Resource>(
    deps,
    iap ? 'in_app_purchases_v2_versions_get_to_many_related' : 'subscriptions_versions_get_to_many_related',
    { pathParams: { id: purchase.id }, query: { limit: 10 } },
    1,
  );
  const target = versions.data.find((v) => v.attributes?.state === 'PREPARE_FOR_SUBMISSION') ?? versions.data[0];
  if (!target) throw new Error('it has no version to submit');
  return {
    label: `${iap ? 'In-app purchase' : 'Subscription'}: ${purchase.name} (${purchase.productId})`,
    relationship: iap ? 'inAppPurchaseVersion' : 'subscriptionVersion',
    type: iap ? 'inAppPurchaseVersions' : 'subscriptionVersions',
    id: target.id,
    names: [purchase.name, purchase.productId],
  };
}

/** Custom product pages with a version that has never been sent to App Review. */
export async function unsentCustomPages(deps: Deps, appId: string): Promise<ReviewItem[]> {
  const pages = await listAll<Resource>(deps, 'apps_app_custom_product_pages_get_to_many_related', { pathParams: { id: appId }, query: { limit: 200 } }, 1);
  const items: ReviewItem[] = [];
  for (const page of pages.data) {
    const name = String(page.attributes?.name ?? page.id);
    const { data } = await listAll<Resource>(deps, 'app_custom_product_pages_app_custom_product_page_versions_get_to_many_related', {
      pathParams: { id: page.id },
      query: { 'filter[state]': UNSENT_STATES.join(','), limit: 10 },
    }, 1);
    for (const v of data) {
      items.push({ label: `Custom product page: ${name}`, relationship: 'appCustomProductPageVersion', type: 'appCustomProductPageVersions', id: v.id, names: [name] });
    }
  }
  return items;
}

/** Product page tests that have not been sent to App Review, and the names of those that can start without it. */
export async function unsentTests(deps: Deps, appId: string): Promise<{ items: ReviewItem[]; needNoReview: string[] }> {
  const { data } = await listAll<Resource>(deps, 'apps_app_store_version_experiments_v2_get_to_many_related', {
    pathParams: { id: appId },
    query: { 'filter[state]': UNSENT_STATES.join(','), limit: 50 },
  }, 1);
  const items: ReviewItem[] = [];
  const needNoReview: string[] = [];
  for (const test of data) {
    const name = String(test.attributes?.name ?? test.id);
    if (test.attributes?.reviewRequired === false) needNoReview.push(name);
    else items.push({ label: `Product page test: ${name}`, relationship: 'appStoreVersionExperimentV2', type: 'appStoreVersionExperiments', id: test.id, names: [name] });
  }
  return { items, needNoReview };
}

/**
 * Game Center items nobody has sent to App Review while no version is being
 * prepared that would take them along, as one sentence. Undefined when there
 * is nothing to say.
 */
export async function gameCenterLeftBehind(deps: Deps, appId: string, versions: VersionRef[]): Promise<string | undefined> {
  // While a version is open, release_check lists them and release_submit sends them.
  if (versions.some((v) => EDITABLE_STATES.includes(v.state))) return undefined;
  const waiting = readyGameCenter(await listGameCenter(deps, appId));
  if (waiting.length === 0) return undefined;
  const count = waiting.length === 1 ? '1 Game Center item has' : `${waiting.length} Game Center items have`;
  const how = versions.some((v) => APPROVED_STATES.includes(v.state))
    ? 'Send them with review_submit_items.'
    : 'Apple takes them on their own only after a version of the app has been approved, so send them with review_submit_items once one has.';
  return `${count} never been sent to App Review, and no version is being prepared that would take them along: ${waiting.map((i) => i.label).join('; ')}. They are not live until Apple approves them. ${how}`;
}
