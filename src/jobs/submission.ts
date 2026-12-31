/** Review submissions: the container Apple reviews, and the things put into one. */
import { callOperation, listAll } from '../api/op.js';
import type { Deps } from '../core/deps.js';
import type { Resource } from './lookup.js';

/** One thing a review submission can carry. */
export interface ReviewItem {
  /** What it is called in previews and results, such as "Achievement: First Word (first.word)". */
  label: string;
  /** The relationship of a submission item it goes under, and the type and id it points at. */
  relationship: string;
  type: string;
  id: string;
  /** What else it answers to when picked by name: its name, its product or vendor ID. */
  names?: string[];
}

/** Everything appforge puts into a submission, so that items already there are recognised. */
const ITEM_RELATIONSHIPS = [
  'appStoreVersion',
  'appCustomProductPageVersion',
  'appStoreVersionExperimentV2',
  'gameCenterAchievementVersion',
  'gameCenterActivityVersion',
  'gameCenterChallengeVersion',
  'gameCenterLeaderboardSetVersion',
  'gameCenterLeaderboardVersion',
  'inAppPurchaseVersion',
  'subscriptionVersion',
  'subscriptionGroupVersion',
];

export async function openSubmissions(deps: Deps, appId: string, states: string[]): Promise<Resource[]> {
  return (
    await listAll<Resource>(deps, 'review_submissions_get_collection', {
      query: { 'filter[app]': appId, 'filter[state]': states.join(','), 'filter[platform]': 'IOS', limit: 50 },
    }, 1)
  ).data;
}

/** What a submission holds, as "type:id" keys. */
export async function submissionContents(deps: Deps, submissionId: string): Promise<Set<string>> {
  const items = await listAll<Resource>(deps, 'review_submissions_items_get_to_many_related', {
    pathParams: { id: submissionId },
    query: { limit: 200, include: ITEM_RELATIONSHIPS.join(',') },
  }, 1);
  const present = new Set<string>();
  for (const item of items.data) {
    for (const rel of Object.values(item.relationships ?? {})) {
      if (rel.data && !Array.isArray(rel.data)) present.add(`${rel.data.type}:${rel.data.id}`);
    }
  }
  return present;
}

export interface DraftSubmission {
  id: string;
  /** True when an earlier, unsent submission was picked up instead of a new one made. */
  resumed: boolean;
  /** Adds the item unless the submission already holds it. */
  add(item: Pick<ReviewItem, 'relationship' | 'type' | 'id'>): Promise<void>;
  /** Reads the contents again, for when Apple may have added something by itself. */
  refresh(): Promise<void>;
  send(): Promise<string>;
}

/** The submission that is being put together and has not been sent, or a new one. */
export async function draftSubmission(deps: Deps, appId: string): Promise<DraftSubmission> {
  const open = await openSubmissions(deps, appId, ['READY_FOR_REVIEW']);
  let id = open[0]?.id;
  const resumed = id !== undefined;
  let present = new Set<string>();
  if (id) present = await submissionContents(deps, id);
  else {
    const created = await callOperation(deps, 'review_submissions_create_instance', {
      body: { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: appId } } } } },
    });
    id = String(created.body.data.id);
  }
  const submissionId = id;
  return {
    id: submissionId,
    resumed,
    add: async (item) => {
      if (present.has(`${item.type}:${item.id}`)) return;
      await callOperation(deps, 'review_submission_items_create_instance', {
        body: {
          data: {
            type: 'reviewSubmissionItems',
            relationships: {
              reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
              [item.relationship]: { data: { type: item.type, id: item.id } },
            },
          },
        },
      });
      present.add(`${item.type}:${item.id}`);
    },
    refresh: async () => {
      present = await submissionContents(deps, submissionId);
    },
    send: async () => {
      const sent = await callOperation(deps, 'review_submissions_update_instance', {
        pathParams: { id: submissionId },
        body: { data: { type: 'reviewSubmissions', id: submissionId, attributes: { submitted: true } } },
      });
      return String(sent.body.data?.attributes?.state ?? 'WAITING_FOR_REVIEW');
    },
  };
}
