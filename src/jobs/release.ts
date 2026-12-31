import { z } from 'zod';
import { callOperation } from '../api/op.js';
import { expandPath } from '../core/accounts.js';
import type { Deps } from '../core/deps.js';
import { defineTool, type Tool } from '../core/tool.js';
import { loadProfile } from '../profile/load.js';
import { gameCenterLeftBehind, purchaseVersion, readyGameCenter } from './extras.js';
import { findApp, IN_REVIEW_STATES, listVersions, orNone, stateWords, type AppRef, type Resource, type VersionRef } from './lookup.js';
import { draftSubmission, openSubmissions, type ReviewItem } from './submission.js';
import {
  CONFLICT_KEYS,
  notReadyLines,
  purchaseLabel,
  readyPurchases,
  runRelease,
  submitPreview,
  type ReleaseReport,
} from './release-core.js';

export const projectDirInput = z.string().describe("The app's project folder, where appforge.json lives");
export const appInput = z.string().optional().describe('Bundle ID, app name or numeric app ID. Or give projectDir instead');
export const optionalProjectDir = z.string().optional().describe("The app's project folder, to take the app from its profile");

/** The app a call is about: named outright, or the one in the project's profile. */
export async function resolveApp(deps: Deps, args: { app?: string | undefined; projectDir?: string | undefined }): Promise<AppRef> {
  if (args.app) return findApp(deps, args.app);
  if (args.projectDir) return findApp(deps, loadProfile(expandPath(deps, args.projectDir)).bundleId);
  throw new Error('Say which app: pass app (bundle ID, name or ID) or projectDir.');
}

export const fixOptions = {
  overwrite: z.array(z.enum(CONFLICT_KEYS)).optional().describe("Where App Store Connect and the profile disagree: replace Apple's value with the profile's"),
  adopt: z.array(z.enum(CONFLICT_KEYS)).optional().describe("Where they disagree: take Apple's value into the profile"),
  renameVersion: z.boolean().optional().describe('Rename the open version to match the newest build'),
  version: z.string().optional().describe('Use the newest build of this version instead of the newest build overall'),
};

export function reportOf(report: ReleaseReport) {
  const { state } = report;
  return {
    app: `${state.app.name} (${state.app.bundleId})`,
    ...(state.build ? { version: state.build.version, build: state.build.buildNumber } : {}),
    ...(state.version ? { versionState: stateWords(state.version.state) } : {}),
  };
}

export async function phasedOf(deps: Deps, versionId: string): Promise<Resource | undefined> {
  const found = await orNone(
    callOperation(deps, 'app_store_versions_app_store_version_phased_release_get_to_one_related', { pathParams: { id: versionId } }),
  );
  return found?.body?.data ?? undefined;
}

export { openSubmissions };

const submitInput = z.object({
  projectDir: projectDirInput,
  version: fixOptions.version,
  skipPurchases: z.boolean().optional().describe('Leave out the in-app purchases and subscriptions that are ready to submit'),
  skipGameCenter: z.boolean().optional().describe('Leave out the Game Center leaderboards, achievements and other items that are waiting to be submitted'),
});
const submitOptions = (args: z.infer<typeof submitInput>) => ({ skipPurchases: args.skipPurchases === true, skipGameCenter: args.skipGameCenter === true });

async function readyReport(deps: Deps, args: z.infer<typeof submitInput>): Promise<ReleaseReport> {
  const report = await runRelease(deps, expandPath(deps, args.projectDir), { apply: false, ...(args.version ? { version: args.version } : {}) });
  if (!report.ready) throw new Error(`Not ready to submit:\n- ${notReadyLines(report).join('\n- ')}`);
  if ((await openSubmissions(deps, report.state.app.id, ['UNRESOLVED_ISSUES'])).length > 0) {
    throw new Error(
      `${report.state.app.name} ${report.state.version?.versionString ?? ''} was rejected and its submission is still open. Send it back with review_resubmit, or withdraw it with release_cancel and submit again.`,
    );
  }
  return report;
}

const phasedActions = {
  start: 'INACTIVE',
  pause: 'PAUSED',
  resume: 'ACTIVE',
  complete: 'COMPLETE',
} as const;

async function phasedTarget(deps: Deps, app: AppRef, action: keyof typeof phasedActions) {
  const versions = await listVersions(deps, app.id);
  if (action === 'start') {
    const version = versions.find((v) => v.state !== 'READY_FOR_DISTRIBUTION' && v.state !== 'REPLACED_WITH_NEW_VERSION');
    if (!version) throw new Error(`${app.name} has no version waiting to be released. A phased release is set up before a version goes live.`);
    return { version, phased: await phasedOf(deps, version.id) };
  }
  const version = versions.find((v) => v.state === 'READY_FOR_DISTRIBUTION');
  if (!version) throw new Error(`${app.name} has no version on the App Store.`);
  const phased = await phasedOf(deps, version.id);
  if (!phased) throw new Error(`Version ${version.versionString} of ${app.name} has no phased release.`);
  return { version, phased };
}

async function versionToRelease(deps: Deps, app: AppRef): Promise<VersionRef> {
  const version = (await listVersions(deps, app.id)).find((v) => v.state === 'PENDING_DEVELOPER_RELEASE');
  if (!version) throw new Error(`${app.name} has no version that is approved and waiting to be released.`);
  return version;
}

async function submissionToCancel(deps: Deps, app: AppRef) {
  const submissions = await openSubmissions(deps, app.id, ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES', 'READY_FOR_REVIEW']);
  const submission = submissions[0];
  if (!submission) throw new Error(`${app.name} has nothing with App Review to withdraw.`);
  const version = (await listVersions(deps, app.id)).find((v) => IN_REVIEW_STATES.includes(v.state) || v.state === 'REJECTED' || v.state === 'METADATA_REJECTED');
  return { submission, version };
}

export const releaseTools: Tool[] = [
  defineTool({
    name: 'release_check',
    description:
      'Check whether an app is ready to submit to the App Store, without changing anything: the build, export compliance, the version, listing text, screenshots, age rating, review information, purchases, price and App Privacy. Lists what release_prepare would fill in, what needs the developer, and what Apple would refuse.',
    effect: 'read',
    input: z.object({ projectDir: projectDirInput, version: fixOptions.version }),
    handler: async (args, deps) => {
      const report = await runRelease(deps, expandPath(deps, args.projectDir), { apply: false, ...(args.version ? { version: args.version } : {}) });
      return { ...reportOf(report), ready: report.ready, wouldDo: report.wouldDo, needsYou: report.needsYou, blocked: report.blocked, notes: report.notes };
    },
  }),
  defineTool({
    name: 'release_prepare',
    description:
      'Fill in everything for an App Store submission that the profile can answer, on the version that is not live yet: create the version, attach the newest build, answer export compliance and age rating, write the review contact, sign-in details and review notes. Never overwrites a value already in App Store Connect that differs from the profile unless told to. Submits nothing.',
    effect: 'draft',
    input: z.object({ projectDir: projectDirInput, ...fixOptions, privacyUpdated: z.boolean().optional().describe('The developer has entered the App Privacy answers in App Store Connect') }),
    handler: async (args, deps) => {
      const { projectDir, ...opts } = args;
      const report = await runRelease(deps, expandPath(deps, projectDir), { apply: true, ...stripUndefined(opts) });
      return { ...reportOf(report), ready: report.ready, done: report.done, needsYou: report.needsYou, blocked: report.blocked, notes: report.notes };
    },
  }),
  defineTool({
    name: 'release_submit',
    description:
      'Submit the prepared version to App Review, together with any in-app purchases, subscriptions and Game Center items that are ready to submit. Refuses while anything is blocked or waiting for the developer. ship normally hands over the confirm for this.',
    effect: 'live',
    input: submitInput,
    preview: async (args, deps) => submitPreview(await readyReport(deps, args), submitOptions(args)),
    handler: async (args, deps) => {
      const report = await readyReport(deps, args);
      const { state } = report;
      const version = state.version!;
      const draft = await draftSubmission(deps, state.app.id);
      const stopped = (label: string, err: unknown, skip: string) =>
        new Error(
          `Could not add ${label} to the submission, so nothing was submitted: ${err instanceof Error ? err.message : String(err)} The unsent submission is still in App Store Connect. Try again, or call release_submit with ${skip}: true to send the version without it and submit it from App Store Connect.`,
        );
      await draft.add({ relationship: 'appStoreVersion', type: 'appStoreVersions', id: version.id });
      const alsoSubmitted: string[] = [];
      for (const purchase of args.skipPurchases ? [] : readyPurchases(state)) {
        try {
          await draft.add(await purchaseVersion(deps, purchase));
          alsoSubmitted.push(purchaseLabel(purchase));
        } catch (err) {
          throw stopped(purchaseLabel(purchase), err, 'skipPurchases');
        }
      }
      const extras: { item: ReviewItem; skip: string }[] = [
        ...(args.skipPurchases ? [] : state.groupVersions.map((item) => ({ item, skip: 'skipPurchases' }))),
        ...(args.skipGameCenter ? [] : readyGameCenter(state.gameCenter).map((item) => ({ item, skip: 'skipGameCenter' }))),
      ];
      // Apple may have pulled a subscription's group in along with it: look again before adding anything twice.
      if (extras.length > 0) await draft.refresh();
      for (const { item, skip } of extras) {
        try {
          await draft.add(item);
          alsoSubmitted.push(item.label);
        } catch (err) {
          throw stopped(item.label, err, skip);
        }
      }
      const sentState = await draft.send();
      const submissionId = draft.id;
      return {
        submitted: `${state.app.name} ${version.versionString} (build ${state.build!.buildNumber})`,
        alsoSubmitted,
        state: sentState,
        submissionId,
        next: 'Apple reviews most submissions within a day or two. review_status shows where it is.',
      };
    },
  }),
  defineTool({
    name: 'release_status',
    description: "Where each version of an app stands: on the App Store, waiting for review, in review, rejected, or approved and waiting to be released. Includes open review submissions and any phased release.",
    effect: 'read',
    input: z.object({ app: appInput, projectDir: optionalProjectDir }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const versions = (await listVersions(deps, app.id)).slice(0, 5);
      const submissions = await openSubmissions(deps, app.id, ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES', 'CANCELING', 'COMPLETING']);
      const live = versions.find((v) => v.state === 'READY_FOR_DISTRIBUTION');
      const phased = live ? await phasedOf(deps, live.id) : undefined;
      const next: string[] = [];
      if (versions.some((v) => v.state === 'PENDING_DEVELOPER_RELEASE')) next.push('A version is approved: release it with release_now.');
      if (submissions.some((s) => s.attributes?.state === 'UNRESOLVED_ISSUES') || versions.some((v) => ['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'].includes(v.state))) {
        next.push('App Review found issues: paste the message into review_reply_prepare.');
      }
      const leftBehind = await gameCenterLeftBehind(deps, app.id, versions);
      if (leftBehind) next.push(leftBehind);
      return {
        app: `${app.name} (${app.bundleId})`,
        versions: versions.map((v) => ({ version: v.versionString, state: stateWords(v.state), ...(v.releaseType ? { release: stateWords(v.releaseType) } : {}) })),
        submissions: submissions.map((s) => ({ id: s.id, state: stateWords(String(s.attributes?.state ?? '')), ...(s.attributes?.submittedDate ? { submitted: s.attributes.submittedDate } : {}) })),
        ...(phased ? { phasedRelease: { state: stateWords(String(phased.attributes?.phasedReleaseState ?? '')), day: phased.attributes?.currentDayNumber ?? 0 } } : {}),
        next,
      };
    },
  }),
  defineTool({
    name: 'release_now',
    description: 'Release an approved version that is waiting for the developer to release it. It then goes to the App Store.',
    effect: 'live',
    input: z.object({ app: appInput, projectDir: optionalProjectDir }),
    preview: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const version = await versionToRelease(deps, app);
      const phased = await phasedOf(deps, version.id);
      return {
        releases: `${app.name} ${version.versionString} to the App Store`,
        rollout: phased ? 'Phased over 7 days' : 'To everyone at once',
      };
    },
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const version = await versionToRelease(deps, app);
      await callOperation(deps, 'app_store_version_release_requests_create_instance', {
        body: { data: { type: 'appStoreVersionReleaseRequests', relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } },
      });
      return { released: `${app.name} ${version.versionString}`, note: 'It can take a few hours to appear on the App Store everywhere.' };
    },
  }),
  defineTool({
    name: 'release_phased',
    description:
      'Control a phased release (Apple rolls an update out to a growing share of users over 7 days). start sets one up on the version that is not live yet; pause, resume and complete act on the version that is rolling out (complete releases it to everyone now).',
    effect: 'live',
    input: z.object({ app: appInput, projectDir: optionalProjectDir, action: z.enum(['start', 'pause', 'resume', 'complete']) }),
    preview: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const { version, phased } = await phasedTarget(deps, app, args.action);
      const words = {
        start: phased ? 'It already has a phased release; nothing will change' : 'Sets up a phased release, which begins when the version goes live',
        pause: 'Pauses the rollout: no new users get this version until it is resumed',
        resume: 'Resumes the rollout',
        complete: 'Releases this version to all users now',
      };
      return { app: app.name, version: version.versionString, does: words[args.action], ...(phased ? { now: stateWords(String(phased.attributes?.phasedReleaseState ?? '')) } : {}) };
    },
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const { version, phased } = await phasedTarget(deps, app, args.action);
      const wanted = phasedActions[args.action];
      if (args.action === 'start') {
        if (!phased) {
          await callOperation(deps, 'app_store_version_phased_releases_create_instance', {
            body: {
              data: {
                type: 'appStoreVersionPhasedReleases',
                attributes: { phasedReleaseState: 'INACTIVE' },
                relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } },
              },
            },
          });
        }
        return { app: app.name, version: version.versionString, phasedRelease: 'set up; it begins when the version goes live' };
      }
      const updated = await callOperation(deps, 'app_store_version_phased_releases_update_instance', {
        pathParams: { id: phased!.id },
        body: { data: { type: 'appStoreVersionPhasedReleases', id: phased!.id, attributes: { phasedReleaseState: wanted } } },
      });
      return { app: app.name, version: version.versionString, phasedRelease: stateWords(String(updated.body.data?.attributes?.phasedReleaseState ?? wanted)) };
    },
  }),
  defineTool({
    name: 'release_cancel',
    description: 'Withdraw what is with App Review. The version goes back to being editable and can be submitted again.',
    effect: 'live',
    input: z.object({ app: appInput, projectDir: optionalProjectDir }),
    preview: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const { submission, version } = await submissionToCancel(deps, app);
      return {
        withdraws: `${app.name}${version ? ` ${version.versionString}` : ''} from App Review`,
        now: stateWords(String(submission.attributes?.state ?? '')),
        note: 'The place in the review queue is lost. The version can be edited and submitted again.',
      };
    },
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const { submission, version } = await submissionToCancel(deps, app);
      const result = await callOperation(deps, 'review_submissions_update_instance', {
        pathParams: { id: submission.id },
        body: { data: { type: 'reviewSubmissions', id: submission.id, attributes: { canceled: true } } },
      });
      return {
        withdrawn: `${app.name}${version ? ` ${version.versionString}` : ''}`,
        state: stateWords(String(result.body.data?.attributes?.state ?? 'CANCELING')),
      };
    },
  }),
];

export function stripUndefined<T extends Record<string, unknown>>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}
