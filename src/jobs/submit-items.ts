/** review_submit_items: sends things to App Review that are not an app version. */
import { z } from 'zod';
import type { Deps } from '../core/deps.js';
import { defineTool, type Tool } from '../core/tool.js';
import { listGameCenter, purchaseVersion, readyGameCenter, unsentCustomPages, unsentGroupVersions, unsentTests } from './extras.js';
import { APPROVED_STATES, IN_REVIEW_STATES, listVersions, type AppRef } from './lookup.js';
import { appInput, optionalProjectDir, resolveApp } from './release.js';
import { listPurchases } from './release-core.js';
import { draftSubmission, openSubmissions, submissionContents, type ReviewItem } from './submission.js';

const KINDS = ['purchases', 'gameCenter', 'customPages', 'tests'] as const;

const input = z.object({
  app: appInput,
  projectDir: optionalProjectDir,
  kinds: z.array(z.enum(KINDS)).optional().describe('Which kinds of thing to send. Default: all of them'),
  only: z.array(z.string()).optional().describe('Send only the items with these names, product IDs or Game Center IDs'),
});

async function waitingItems(deps: Deps, app: AppRef, kinds: readonly (typeof KINDS)[number][]): Promise<{ items: ReviewItem[]; asides: string[] }> {
  const items: ReviewItem[] = [];
  const asides: string[] = [];
  if (kinds.includes('purchases')) {
    const ready = (await listPurchases(deps, app.id)).filter((p) => p.state === 'READY_TO_SUBMIT');
    for (const purchase of ready) items.push(await purchaseVersion(deps, purchase));
    const groups = new Map(ready.flatMap((p) => (p.group ? [[p.group.id, p.group] as const] : [])));
    items.push(...(await unsentGroupVersions(deps, [...groups.values()])));
  }
  if (kinds.includes('gameCenter')) items.push(...readyGameCenter(await listGameCenter(deps, app.id)));
  if (kinds.includes('customPages')) items.push(...(await unsentCustomPages(deps, app.id)));
  if (kinds.includes('tests')) {
    const tests = await unsentTests(deps, app.id);
    items.push(...tests.items);
    for (const name of tests.needNoReview) {
      asides.push(`The product page test ${name} needs no review: start it with asc_call and app_store_version_experiments_v2_update_instance (started: true).`);
    }
  }
  return { items, asides };
}

async function plan(deps: Deps, args: z.infer<typeof input>): Promise<{ app: AppRef; items: ReviewItem[] }> {
  const app = await resolveApp(deps, args);
  // A submission someone started and did not send goes out with whatever is added to it.
  const unsent = (await openSubmissions(deps, app.id, ['READY_FOR_REVIEW']))[0];
  if (unsent && [...(await submissionContents(deps, unsent.id))].some((key) => key.startsWith('appStoreVersions:'))) {
    throw new Error(
      `${app.name} has a submission that was put together and not sent, and it holds an app version. Send it with release_submit, which takes purchases and Game Center items along, or withdraw it with release_cancel. Then run this again for what is left.`,
    );
  }
  const { items, asides } = await waitingItems(deps, app, args.kinds ?? KINDS);
  if (items.length === 0) {
    throw new Error(
      [`${app.name} has nothing waiting to be sent to App Review apart from app versions, which go with ship or release_submit.`, ...asides].join(' '),
    );
  }
  // Without a version in the submission, Apple wants one that it has approved before.
  const versions = await listVersions(deps, app.id);
  if (!versions.some((v) => APPROVED_STATES.includes(v.state))) {
    const inReview = versions.find((v) => IN_REVIEW_STATES.includes(v.state));
    throw new Error(
      `Apple takes these on their own only after a version of ${app.name} has been approved, and none has been yet. ` +
        (inReview
          ? `Version ${inReview.versionString} is in review: run this again once Apple approves it. To send them with the version instead, withdraw it with release_cancel and submit it again with release_submit, which takes purchases and Game Center items along; that starts the review over.`
          : 'Submit a version with ship or release_submit, which takes purchases and Game Center items along.') +
        ` Waiting: ${items.map((i) => i.label).join('; ')}.`,
    );
  }
  if (!args.only) return { app, items };
  const answersTo = (item: ReviewItem, name: string) => (item.names ?? []).some((n) => n.toLowerCase() === name.trim().toLowerCase());
  const unknown = args.only.filter((name) => !items.some((item) => answersTo(item, name)));
  if (unknown.length > 0) {
    throw new Error(`Nothing waiting to be submitted is called ${unknown.join(', ')}. Waiting: ${items.map((i) => i.label).join('; ')}.`);
  }
  return { app, items: items.filter((item) => args.only!.some((name) => answersTo(item, name))) };
}

export const submitItemsTools: Tool[] = [
  defineTool({
    name: 'review_submit_items',
    description:
      'Send things to App Review that are not an app version: custom product pages, product page tests, Game Center leaderboards and achievements, in-app purchases and subscriptions. Finds what has never been submitted, shows it, and sends it as one submission. Use it for a custom product page or a test, and for items that were left out when a version was submitted. A version itself goes with ship or release_submit.',
    effect: 'live',
    input,
    preview: async (args, deps) => {
      const { app, items } = await plan(deps, args);
      return { app: app.name, submits: items.map((i) => i.label), appVersion: 'None goes with these. To submit a version, use ship or release_submit.' };
    },
    handler: async (args, deps) => {
      const { app, items } = await plan(deps, args);
      const draft = await draftSubmission(deps, app.id);
      const added: string[] = [];
      for (const item of items) {
        try {
          await draft.add(item);
          added.push(item.label);
        } catch (err) {
          throw new Error(
            `Could not add ${item.label} to the submission, so nothing was sent: ${err instanceof Error ? err.message : String(err)}` +
              (added.length ? ` Added before that: ${added.join('; ')}.` : '') +
              ' The unsent submission is still in App Store Connect. Fix the item and run this again, or leave it out with only.',
          );
        }
      }
      let state: string;
      try {
        state = await draft.send();
      } catch (err) {
        throw new Error(
          `Apple did not take the submission: ${err instanceof Error ? err.message : String(err)} It is still in App Store Connect, unsent, and holds: ${added.join('; ')}. Once that is sorted out, run this again to send it.`,
        );
      }
      return {
        submitted: added,
        state,
        submissionId: draft.id,
        next: 'Apple reviews most submissions within a day or two. review_status shows where it is.',
      };
    },
  }),
];
