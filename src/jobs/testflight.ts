import { z } from 'zod';
import { callOperation, listAll } from '../api/op.js';
import { expandPath } from '../core/accounts.js';
import { loadConfig, type Config } from '../core/config.js';
import type { Deps } from '../core/deps.js';
import { defineTool, type Tool } from '../core/tool.js';
import { loadProfile } from '../profile/load.js';
import { getContact, getDemoPassword, getTesters, setTesters, type Tester } from '../profile/private.js';
import { GROUP_TITLES, isConfirmed, type Group, type Profile } from '../profile/schema.js';
import { checkText } from '../profile/text.js';
import { betaStateOf, findApp, orNone, recentBuilds, stateWords, type AppRef, type BuildInfo, type Resource } from './lookup.js';
import { appInput, optionalProjectDir, projectDirInput, resolveApp } from './release.js';
import { stoppedAt, type Need } from './release-core.js';
import { CONFIRM_INSTRUCTION, offerUpload, registerDestination, testerInput } from './ship.js';

type Kind = 'private' | 'public';

interface TfOptions {
  kind: Kind;
  apply: boolean;
  testers?: Tester[] | undefined;
  limit?: number | undefined;
  /** Use the newest build of this version instead of the newest build of all. */
  version?: string | undefined;
  /** Replace a different demo account already in the beta review details with the profile's. */
  overwriteSignIn?: boolean | undefined;
  group?: string | undefined;
}

interface Step {
  will: string;
  did: string;
  run: () => Promise<void>;
}

interface TfState {
  profile: Profile;
  config: Config;
  app: AppRef;
  build?: BuildInfo;
  betaState?: string;
  groups: Resource[];
  group?: Resource;
  groupBuildIds: string[];
  groupTesters: Resource[];
  betaAppLocalizations: Resource[];
  betaBuildLocalizations: Resource[];
  betaReviewDetail?: Resource;
}

interface TfReport {
  state: TfState;
  groupName: string;
  done: string[];
  wouldDo: string[];
  live: Step[];
  needsYou: Need[];
  blocked: string[];
  notes: string[];
  alreadyInvited: number;
  publicLink?: string;
  ready: boolean;
}

const has = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const lower = (email: string) => email.trim().toLowerCase();

async function groupsOf(deps: Deps, appId: string): Promise<Resource[]> {
  return (await listAll<Resource>(deps, 'apps_beta_groups_get_to_many_related', { pathParams: { id: appId }, query: { limit: 200 } }, 2)).data;
}

async function testersIn(deps: Deps, groupId: string): Promise<{ data: Resource[]; moreAvailable: boolean }> {
  return listAll<Resource>(deps, 'beta_groups_beta_testers_get_to_many_related', { pathParams: { id: groupId }, query: { limit: 200 } }, 5);
}

async function buildsIn(deps: Deps, groupId: string): Promise<Resource[]> {
  return (await listAll<Resource>(deps, 'beta_groups_builds_get_to_many_related', { pathParams: { id: groupId }, query: { limit: 200 } }, 2)).data;
}

function groupNameFor(profile: Profile, opts: TfOptions): string {
  return opts.group ?? (opts.kind === 'private' ? profile.testflight.privateGroup : profile.testflight.publicGroup);
}

/** Invites people one at a time. If one fails, says who was invited, who failed and who is still to go. */
async function inviteEach(deps: Deps, groupId: string, testers: Tester[]): Promise<void> {
  const invited: string[] = [];
  for (const [i, t] of testers.entries()) {
    try {
      await callOperation(deps, 'beta_testers_create_instance', {
        body: {
          data: {
            type: 'betaTesters',
            attributes: { email: t.email, ...(t.firstName ? { firstName: t.firstName } : {}), ...(t.lastName ? { lastName: t.lastName } : {}) },
            relationships: { betaGroups: { data: [{ type: 'betaGroups', id: groupId }] } },
          },
        },
      });
    } catch (err) {
      throw new Error(
        `${t.email} could not be invited: ${err instanceof Error ? err.message : String(err)}` +
          (invited.length ? ` Invited before that: ${invited.join(', ')}.` : '') +
          ` Not invited yet: ${testers.slice(i).map((x) => x.email).join(', ')}.` +
          ' They are remembered: run it again to invite the rest, or drop one with testflight_remove_testers.',
      );
    }
    invited.push(t.email);
  }
}

async function gather(deps: Deps, profile: Profile, opts: TfOptions): Promise<TfState> {
  const app = await findApp(deps, profile.bundleId);
  const build = (await recentBuilds(deps, app.id, opts.version ? { version: opts.version, limit: 20 } : {})).find((b) => !b.expired);
  const groups = await groupsOf(deps, app.id);
  const wanted = groupNameFor(profile, opts);
  const group = groups.find((g) => g.attributes?.name === wanted && g.attributes?.isInternalGroup !== true);
  const state: TfState = {
    profile,
    config: loadConfig(deps),
    app,
    ...(build ? { build } : {}),
    groups,
    ...(group ? { group } : {}),
    groupBuildIds: [],
    groupTesters: [],
    betaAppLocalizations: (await listAll<Resource>(deps, 'apps_beta_app_localizations_get_to_many_related', { pathParams: { id: app.id }, query: { limit: 200 } }, 1)).data,
    betaBuildLocalizations: [],
  };
  if (build) {
    const betaState = await betaStateOf(deps, build.id);
    if (betaState) state.betaState = betaState;
    state.betaBuildLocalizations = (
      await listAll<Resource>(deps, 'builds_beta_build_localizations_get_to_many_related', { pathParams: { id: build.id }, query: { limit: 200 } }, 1)
    ).data;
  }
  if (group) {
    state.groupBuildIds = (await buildsIn(deps, group.id)).map((b) => b.id);
    state.groupTesters = (await testersIn(deps, group.id)).data;
  }
  const detail = await orNone(callOperation(deps, 'apps_beta_app_review_detail_get_to_one_related', { pathParams: { id: app.id } }));
  if (detail?.body?.data) state.betaReviewDetail = detail.body.data;
  return state;
}

function plan(deps: Deps, s: TfState, opts: TfOptions) {
  const fixes: Step[] = [];
  const live: Step[] = [];
  const needs: Need[] = [];
  const blocked: string[] = [];
  const notes: string[] = [];
  const unconfirmed = new Set<Group>();
  const { profile, app, build, config } = s;
  const groupName = groupNameFor(profile, opts);

  if (!build) {
    blocked.push(`There is no build${opts.version ? ` of version ${opts.version}` : ''} yet. Upload one (build_upload, EAS or Xcode), then run this again.`);
  } else if (build.state === 'PROCESSING') {
    blocked.push(`Build ${build.buildNumber} (${build.version}) is still processing. Wait for it with build_status (waitMinutes), then run this again.`);
  } else if (build.state !== 'VALID') {
    blocked.push(`Build ${build.buildNumber} (${build.version}) did not pass processing (${build.state}). Upload a fixed build.`);
  } else if (s.betaState === 'BETA_REJECTED') {
    blocked.push(`Build ${build.buildNumber} was rejected in beta review. Fix the issue Apple describes in App Store Connect and upload a new build.`);
  }
  const usable = build !== undefined && blocked.length === 0;

  // Sign-in details are part of what beta review reads.
  if (!isConfirmed(profile, 'signIn')) unconfirmed.add('signIn');

  if (usable) {
    // Export compliance: a build cannot go to outside testers without it.
    if (build.usesNonExemptEncryption === undefined) {
      const answer = profile.encryption.usesNonExemptEncryption;
      if (answer === null) {
        needs.push({ what: 'The export compliance answer', how: 'Set encryption.usesNonExemptEncryption in appforge.json, then confirm it.', holdsSubmit: true });
      } else if (!isConfirmed(profile, 'encryption')) {
        unconfirmed.add('encryption');
      } else {
        const words = `${answer ? 'uses' : 'does not use'} non-exempt encryption`;
        fixes.push({
          will: `Answer export compliance on build ${build.buildNumber}: ${words}`,
          did: `Answered export compliance on build ${build.buildNumber}: ${words}`,
          run: async () => {
            await callOperation(deps, 'builds_update_instance', {
              pathParams: { id: build.id },
              body: { data: { type: 'builds', id: build.id, attributes: { usesNonExemptEncryption: answer } } },
            });
          },
        });
      }
    }

    // Test information shown to testers.
    const contact = getContact(config);
    const feedbackEmail = profile.testflight.feedbackEmail ?? contact?.email;
    const description = profile.testflight.description?.trim() || profile.about.summary.trim();
    const info = s.betaAppLocalizations.find((l) => l.attributes?.locale === app.primaryLocale) ?? s.betaAppLocalizations[0];
    const infoAttributes: Record<string, string> = {};
    const infoParts: string[] = [];
    if (!has(info?.attributes?.feedbackEmail)) {
      if (feedbackEmail) {
        infoAttributes.feedbackEmail = feedbackEmail;
        infoParts.push('feedback email');
      } else {
        needs.push({ what: 'A feedback email for testers', how: 'Set testflight.feedbackEmail in appforge.json, or run contact_set.', holdsSubmit: true });
      }
    }
    if (!has(info?.attributes?.description)) {
      if (description) {
        infoAttributes.description = description;
        infoParts.push('description');
      } else {
        needs.push({ what: 'What the app does, in two or three sentences', how: 'Write it under about.summary in appforge.json. Testers see it in TestFlight.', holdsSubmit: true });
      }
    }
    if (infoParts.length > 0) {
      fixes.push({
        will: `Fill in the TestFlight test information: ${infoParts.join(', ')}`,
        did: `Filled in the TestFlight test information: ${infoParts.join(', ')}`,
        run: async () => {
          if (info) {
            await callOperation(deps, 'beta_app_localizations_update_instance', {
              pathParams: { id: info.id },
              body: { data: { type: 'betaAppLocalizations', id: info.id, attributes: infoAttributes } },
            });
          } else {
            await callOperation(deps, 'beta_app_localizations_create_instance', {
              body: {
                data: {
                  type: 'betaAppLocalizations',
                  attributes: { locale: app.primaryLocale, ...infoAttributes },
                  relationships: { app: { data: { type: 'apps', id: app.id } } },
                },
              },
            });
          }
        },
      });
    }

    // What to test, on this build.
    const blank = s.betaBuildLocalizations.filter((l) => !has(l.attributes?.whatsNew));
    if (s.betaBuildLocalizations.length === 0 || blank.length > 0) {
      const whatToTest = profile.testflight.whatToTest.trim();
      if (!whatToTest) {
        needs.push({ what: 'What testers should try', how: 'Set testflight.whatToTest in appforge.json, or call testflight_notes_set with text.', holdsSubmit: true });
      } else {
        fixes.push({
          will: `Set "What to Test" on build ${build.buildNumber}`,
          did: `Set "What to Test" on build ${build.buildNumber}`,
          run: async () => {
            if (s.betaBuildLocalizations.length === 0) {
              await callOperation(deps, 'beta_build_localizations_create_instance', {
                body: {
                  data: {
                    type: 'betaBuildLocalizations',
                    attributes: { locale: app.primaryLocale, whatsNew: whatToTest },
                    relationships: { build: { data: { type: 'builds', id: build.id } } },
                  },
                },
              });
            }
            for (const l of blank) {
              await callOperation(deps, 'beta_build_localizations_update_instance', {
                pathParams: { id: l.id },
                body: { data: { type: 'betaBuildLocalizations', id: l.id, attributes: { whatsNew: whatToTest } } },
              });
            }
          },
        });
      }
    }

    // Beta review information.
    const detail = s.betaReviewDetail;
    const d = detail?.attributes ?? {};
    const reviewAttributes: Record<string, unknown> = {};
    const reviewParts: string[] = [];
    if (!has(d.contactEmail)) {
      if (contact) {
        Object.assign(reviewAttributes, { contactFirstName: contact.firstName, contactLastName: contact.lastName, contactPhone: contact.phone, contactEmail: contact.email });
        reviewParts.push('contact');
      } else {
        needs.push({ what: 'The review contact (name, phone, email)', how: 'Run contact_set once; it is kept outside the project.', holdsSubmit: true });
      }
    }
    const required = profile.signIn.required;
    if (required === null) {
      needs.push({ what: 'Whether reviewers need to sign in', how: 'Set signIn.required in appforge.json, then confirm it.', holdsSubmit: true });
    } else if (isConfirmed(profile, 'signIn')) {
      const ascRequired = d.demoAccountRequired === true;
      const ascName = ascRequired && has(d.demoAccountName) ? d.demoAccountName : undefined;
      const wantedName = required ? profile.signIn.demoUsername : undefined;
      if (required && !profile.signIn.demoUsername) {
        needs.push({ what: 'The demo account username', how: 'Set signIn.demoUsername in appforge.json, then confirm it.', holdsSubmit: true });
      } else if (ascRequired && ascName !== wantedName && !opts.overwriteSignIn) {
        // Never replace what is already with Apple without being told to.
        needs.push({
          what: 'The beta review sign-in details in App Store Connect differ from the profile',
          how: 'To keep App Store Connect\'s, change signIn in appforge.json to match and confirm it. To use the profile\'s, call ship again with overwrite: ["signIn"].',
          holdsSubmit: true,
          appStoreConnect: { required: ascRequired, demoUsername: ascName },
          profile: { required, demoUsername: wantedName },
        });
      } else if (required) {
        if (!ascRequired || ascName !== wantedName) {
          const password = getDemoPassword(config, profile.bundleId);
          // A new account name without its password would be left with the old password, so wait for it.
          if (!password && (ascName !== undefined || !has(d.demoAccountPassword))) {
            needs.push({ what: 'The demo account password', how: `Type it by hand into the private config as "demoPasswords": { "${profile.bundleId}": "..." }. No tool accepts it.`, holdsSubmit: true });
          } else {
            Object.assign(reviewAttributes, { demoAccountRequired: true, demoAccountName: wantedName, ...(password ? { demoAccountPassword: password } : {}) });
            reviewParts.push('sign-in details');
          }
        }
      } else if (typeof d.demoAccountRequired !== 'boolean' || ascRequired) {
        reviewAttributes.demoAccountRequired = false;
        reviewParts.push('sign-in details');
      }
    }
    if (reviewParts.length > 0 && detail) {
      fixes.push({
        will: `Fill in the beta review information: ${reviewParts.join(', ')}`,
        did: `Filled in the beta review information: ${reviewParts.join(', ')}`,
        run: async () => {
          await callOperation(deps, 'beta_app_review_details_update_instance', {
            pathParams: { id: detail.id },
            body: { data: { type: 'betaAppReviewDetails', id: detail.id, attributes: reviewAttributes } },
          });
        },
      });
    }

    // The group. An empty group reaches nobody, so creating one is a draft step.
    if (!s.group) {
      fixes.push({
        will: `Create the test group "${groupName}"`,
        did: `Created the test group "${groupName}"`,
        run: async () => {
          await callOperation(deps, 'beta_groups_create_instance', {
            body: {
              data: {
                type: 'betaGroups',
                attributes: { name: groupName, isInternalGroup: false },
                relationships: { app: { data: { type: 'apps', id: app.id } } },
              },
            },
          });
        },
      });
    }
  }

  // --- The live step ---------------------------------------------------------
  const group = s.group;
  const needGroup = (): Resource => {
    if (!group) throw new Error(`The test group "${groupName}" does not exist yet.`);
    return group;
  };
  let publicLink: string | undefined;
  if (usable) {
    if (!s.groupBuildIds.includes(build.id)) {
      live.push({
        will: `Add build ${build.buildNumber} (${build.version}) to "${groupName}"`,
        did: `Added build ${build.buildNumber} (${build.version}) to "${groupName}"`,
        run: async () => {
          await callOperation(deps, 'beta_groups_builds_create_to_many_relationship', {
            pathParams: { id: needGroup().id },
            body: { data: [{ type: 'builds', id: build.id }] },
          });
        },
      });
    }
    const review = s.betaState;
    if (review === undefined || review === 'READY_FOR_BETA_SUBMISSION' || review === 'MISSING_EXPORT_COMPLIANCE') {
      const tail = 'for beta review (Apple reviews the first build of each version, usually within a day)';
      live.push({
        will: `Submit build ${build.buildNumber} ${tail}`,
        did: `Submitted build ${build.buildNumber} ${tail}`,
        run: async () => {
          await callOperation(deps, 'beta_app_review_submissions_create_instance', {
            body: { data: { type: 'betaAppReviewSubmissions', relationships: { build: { data: { type: 'builds', id: build.id } } } } },
          });
        },
      });
    } else if (review === 'WAITING_FOR_BETA_REVIEW' || review === 'IN_BETA_REVIEW') {
      notes.push(`Build ${build.buildNumber} is ${stateWords(review)}. Testers get it once Apple approves.`);
    }

    if (opts.kind === 'private') {
      const inGroup = new Set(s.groupTesters.map((t) => lower(String(t.attributes?.email ?? ''))));
      const wanted = new Map<string, Tester>();
      for (const t of [...getTesters(config, profile.bundleId, groupName), ...(opts.testers ?? [])]) {
        if (!wanted.has(lower(t.email))) wanted.set(lower(t.email), t);
      }
      const invite = [...wanted.values()].filter((t) => !inGroup.has(lower(t.email)));
      if (invite.length > 0) {
        const list = invite.map((t) => t.email).join(', ');
        const people = `${invite.length} ${invite.length === 1 ? 'person' : 'people'} by email: ${list}`;
        live.push({
          will: `Invite ${people}`,
          did: `Invited ${people}`,
          run: () => inviteEach(deps, needGroup().id, invite),
        });
      } else if (inGroup.size === 0) {
        needs.push({
          what: 'Who to invite',
          how: 'Pass testers: [{ "email": ..., "firstName": ..., "lastName": ... }]. They are remembered on this computer for the next build.',
          holdsSubmit: true,
        });
      }
    } else {
      const a = group?.attributes ?? {};
      if (has(a.publicLink)) publicLink = a.publicLink;
      const limitWords = opts.limit ? `, limited to ${opts.limit} testers` : '';
      const linkAttributes = { publicLinkEnabled: true, ...(opts.limit ? { publicLinkLimitEnabled: true, publicLinkLimit: opts.limit } : {}) };
      const setLink = async () => {
        const g = needGroup();
        await callOperation(deps, 'beta_groups_update_instance', {
          pathParams: { id: g.id },
          body: { data: { type: 'betaGroups', id: g.id, attributes: linkAttributes } },
        });
      };
      if (a.publicLinkEnabled !== true) {
        live.push({ will: `Turn on the public link${limitWords}`, did: `Turned on the public link${limitWords}`, run: setLink });
      } else if (opts.limit && a.publicLinkLimit !== opts.limit) {
        live.push({ will: `Set the public link limit to ${opts.limit} testers`, did: `Set the public link limit to ${opts.limit} testers`, run: setLink });
      }
    }
  }
  const alreadyInvited = s.groupTesters.length;
  needs.unshift(
    ...[...unconfirmed].map((g) => ({
      what: `The profile's "${GROUP_TITLES[g]}" facts are not confirmed`,
      how: 'Show them to the developer (profile_check lists them), then call profile_confirm.',
      holdsSubmit: true,
    })),
  );
  return { fixes, live, needs, blocked, notes, groupName, alreadyInvited, publicLink };
}

async function runTestflight(deps: Deps, projectDir: string, opts: TfOptions): Promise<TfReport> {
  const done: string[] = [];
  let state!: TfState;
  let p!: ReturnType<typeof plan>;
  for (let round = 0; round < 3; round++) {
    state = await gather(deps, loadProfile(projectDir), opts);
    p = plan(deps, state, opts);
    if (!opts.apply || p.fixes.length === 0) break;
    for (const fix of p.fixes) {
      try {
        await fix.run();
      } catch (err) {
        throw stoppedAt(fix.will, err, done);
      }
      done.push(fix.did);
    }
  }
  const wouldDo = p.fixes.map((f) => f.will);
  const held = p.blocked.length > 0 || p.needs.some((need) => need.holdsSubmit);
  return {
    state,
    groupName: p.groupName,
    done,
    wouldDo,
    live: p.live,
    needsYou: p.needs,
    blocked: p.blocked,
    notes: p.notes,
    alreadyInvited: p.alreadyInvited,
    ...(p.publicLink ? { publicLink: p.publicLink } : {}),
    ready: !held && (p.live.length > 0 || wouldDo.length > 0),
  };
}

function previewOf(report: TfReport, kind: Kind) {
  const { state } = report;
  return {
    app: state.app.name,
    build: `${state.build!.buildNumber} (${state.build!.version})`,
    group: report.groupName,
    does: [...report.wouldDo, ...report.live.map((l) => l.will)],
    ...(kind === 'private' ? { alreadyInvited: report.alreadyInvited } : {}),
    note:
      kind === 'private'
        ? 'TestFlight emails each new person an invitation. They can install the build once Apple has approved it in beta review.'
        : 'Anyone with the link can join, up to the limit. The link works once Apple has approved the build in beta review.',
  };
}

function requireReady(report: TfReport): void {
  const lines = [...report.blocked, ...report.needsYou.filter((need) => need.holdsSubmit).map((need) => `${need.what}. ${need.how}`)];
  if (lines.length > 0) throw new Error(`Not ready: ${lines.join('; ')}`);
  if (!report.ready) {
    throw new Error(
      `Nothing to do: build ${report.state.build?.buildNumber ?? ''} is already with "${report.groupName}".${report.publicLink ? ` The public link is ${report.publicLink}` : ''}`,
    );
  }
}

async function goLive(deps: Deps, projectDir: string, opts: TfOptions) {
  // The draft fills first, then the steps that reach people.
  const report = await runTestflight(deps, projectDir, { ...opts, apply: true });
  if (report.blocked.length > 0 || report.needsYou.some((need) => need.holdsSubmit) || report.live.length === 0) requireReady({ ...report, ready: false });
  const done = [...report.done];
  const { state } = report;
  // The user has agreed to invite these people, so remember them before the first invitation goes out:
  // if one fails, the next run still knows who is left.
  if (opts.kind === 'private' && opts.testers?.length) {
    setTesters(deps, state.profile.bundleId, report.groupName, [...getTesters(state.config, state.profile.bundleId, report.groupName), ...opts.testers]);
  }
  for (const step of report.live) {
    try {
      await step.run();
    } catch (err) {
      throw stoppedAt(step.will, err, done);
    }
    done.push(step.did);
  }
  const betaReview = state.build ? await betaStateOf(deps, state.build.id) : undefined;
  let publicLink: string | undefined;
  if (opts.kind === 'public') {
    const group = (await groupsOf(deps, state.app.id)).find((g) => g.attributes?.name === report.groupName);
    if (has(group?.attributes?.publicLink)) publicLink = group.attributes.publicLink;
  }
  return {
    app: state.app.name,
    build: state.build!.buildNumber,
    group: report.groupName,
    done,
    ...(betaReview ? { betaReview: stateWords(betaReview) } : {}),
    ...(opts.kind === 'public'
      ? { publicLink: publicLink ?? 'not issued yet: check testflight_status in a minute', note: 'The link works for new testers after Apple approves the build in beta review.' }
      : {}),
    next: 'testflight_status shows the beta review state and who has joined.',
  };
}

const privateInput = z.object({
  projectDir: projectDirInput,
  testers: z.array(testerInput).optional().describe('People to invite. Remembered on this computer, so only needed the first time or to add someone'),
  group: z.string().optional().describe('Group name. Default: the one in the profile ("Friends and Family")'),
  version: z.string().optional().describe('Send the newest build of this version. Default: the newest build of all'),
});
const publicInput = z.object({
  projectDir: projectDirInput,
  limit: z.number().int().min(1).max(10000).optional().describe('The most testers who may join through the link'),
  group: z.string().optional().describe('Group name. Default: the one in the profile ("Public Testers")'),
  version: z.string().optional().describe('Send the newest build of this version. Default: the newest build of all'),
});

async function namedGroup(deps: Deps, args: { app?: string | undefined; projectDir?: string | undefined; group: string }) {
  const app = await resolveApp(deps, args);
  const groups = await groupsOf(deps, app.id);
  const group = groups.find((g) => g.attributes?.name === args.group);
  if (!group) {
    throw new Error(`${app.name} has no test group called "${args.group}". Its groups: ${groups.map((g) => String(g.attributes?.name)).join(', ') || 'none'}.`);
  }
  return { app, group, testers: (await testersIn(deps, group.id)).data };
}

const addInput = z.object({ app: appInput, projectDir: optionalProjectDir, group: z.string(), testers: z.array(testerInput).min(1) });
const removeInput = z.object({ app: appInput, projectDir: optionalProjectDir, group: z.string(), emails: z.array(z.email()).min(1) });

async function addPlan(deps: Deps, args: z.infer<typeof addInput>) {
  const found = await namedGroup(deps, args);
  const there = new Map(found.testers.map((t) => [lower(String(t.attributes?.email ?? '')), String(t.attributes?.email ?? '')]));
  const seen = new Set<string>();
  const invite = args.testers.filter((t) => {
    const key = lower(t.email);
    if (there.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const alreadyThere = args.testers.filter((t) => there.has(lower(t.email))).map((t) => there.get(lower(t.email))!);
  return { ...found, invite, alreadyThere };
}

async function removePlan(deps: Deps, args: z.infer<typeof removeInput>) {
  const found = await namedGroup(deps, args);
  const wanted = new Set(args.emails.map(lower));
  const remove = found.testers.filter((t) => wanted.has(lower(String(t.attributes?.email ?? ''))));
  const present = new Set(remove.map((t) => lower(String(t.attributes?.email ?? ''))));
  return { ...found, remove, notInGroup: args.emails.filter((e) => !present.has(lower(e))) };
}

export const testflightTools: Tool[] = [
  defineTool({
    name: 'testflight_status',
    description:
      "TestFlight at a glance for one app: recent builds and whether outside testers can have them yet (beta review state), each test group with its tester count and builds, and any public link.",
    effect: 'read',
    input: z.object({ app: appInput, projectDir: optionalProjectDir }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const builds = (await recentBuilds(deps, app.id, { limit: 5 })).filter((b) => !b.expired);
      const buildRows = [];
      for (const b of builds) {
        const state = b.state === 'VALID' ? await betaStateOf(deps, b.id) : undefined;
        buildRows.push({ buildNumber: b.buildNumber, version: b.version, uploaded: b.uploaded, externalTesting: stateWords(state ?? b.state) });
      }
      const groups = [];
      for (const g of await groupsOf(deps, app.id)) {
        const testers = await testersIn(deps, g.id);
        const groupBuilds = await buildsIn(deps, g.id);
        const a = g.attributes ?? {};
        groups.push({
          name: String(a.name ?? ''),
          kind: a.isInternalGroup ? 'internal' : 'external',
          testers: testers.moreAvailable ? `${testers.data.length}+` : testers.data.length,
          builds: groupBuilds.map((b) => String(b.attributes?.version ?? '')),
          ...(a.publicLinkEnabled && a.publicLink ? { publicLink: a.publicLink, ...(a.publicLinkLimitEnabled ? { publicLinkLimit: a.publicLinkLimit } : {}) } : {}),
        });
      }
      return { app: app.name, builds: buildRows, groups };
    },
  }),
  defineTool({
    name: 'testflight_private',
    description:
      "Get the newest build to friends and family by email. Fills in the test information, what to test and the beta review details from the profile, creates the group if needed, adds the build, submits it for beta review when Apple needs that, and invites the people given (plus those remembered from last time). Uses an external group, since internal testers must be members of the App Store Connect team.",
    effect: 'live',
    input: privateInput,
    preview: async (args, deps) => {
      const report = await runTestflight(deps, expandPath(deps, args.projectDir), { kind: 'private', apply: false, testers: args.testers, group: args.group, version: args.version });
      requireReady(report);
      return previewOf(report, 'private');
    },
    handler: async (args, deps) => goLive(deps, expandPath(deps, args.projectDir), { kind: 'private', apply: true, testers: args.testers, group: args.group, version: args.version }),
  }),
  defineTool({
    name: 'testflight_public',
    description:
      'Open the newest build to the public through a TestFlight link. Fills in the test information from the profile, creates the group if needed, adds the build, submits it for beta review when Apple needs that, turns on the public link (with an optional tester limit) and returns the link.',
    effect: 'live',
    input: publicInput,
    preview: async (args, deps) => {
      const report = await runTestflight(deps, expandPath(deps, args.projectDir), { kind: 'public', apply: false, limit: args.limit, group: args.group, version: args.version });
      requireReady(report);
      return previewOf(report, 'public');
    },
    handler: async (args, deps) => goLive(deps, expandPath(deps, args.projectDir), { kind: 'public', apply: true, limit: args.limit, group: args.group, version: args.version }),
  }),
  defineTool({
    name: 'testflight_add_testers',
    description: 'Invite more people to a test group by email. They are also remembered on this computer for later builds.',
    effect: 'live',
    input: addInput,
    preview: async (args, deps) => {
      const p = await addPlan(deps, args);
      return { group: args.group, invites: p.invite.map((t) => t.email), alreadyThere: p.alreadyThere, note: 'TestFlight emails each new person an invitation.' };
    },
    handler: async (args, deps) => {
      const p = await addPlan(deps, args);
      setTesters(deps, p.app.bundleId, args.group, [...getTesters(loadConfig(deps), p.app.bundleId, args.group), ...args.testers]);
      await inviteEach(deps, p.group.id, p.invite);
      return { group: args.group, invited: p.invite.map((t) => t.email), alreadyThere: p.alreadyThere };
    },
  }),
  defineTool({
    name: 'testflight_remove_testers',
    description: 'Remove people from a test group by email. They lose access to its builds and are forgotten from the remembered list.',
    effect: 'live',
    input: removeInput,
    preview: async (args, deps) => {
      const p = await removePlan(deps, args);
      return { group: args.group, removes: p.remove.map((t) => String(t.attributes?.email ?? '')), notInGroup: p.notInGroup, note: 'They lose access to the test builds.' };
    },
    handler: async (args, deps) => {
      const p = await removePlan(deps, args);
      if (p.remove.length > 0) {
        await callOperation(deps, 'beta_groups_beta_testers_delete_to_many_relationship', {
          pathParams: { id: p.group.id },
          body: { data: p.remove.map((t) => ({ type: 'betaTesters', id: t.id })) },
        });
      }
      const gone = new Set(args.emails.map(lower));
      setTesters(deps, p.app.bundleId, args.group, getTesters(loadConfig(deps), p.app.bundleId, args.group).filter((t) => !gone.has(lower(t.email))));
      return { group: args.group, removed: p.remove.map((t) => String(t.attributes?.email ?? '')), notInGroup: p.notInGroup };
    },
  }),
  defineTool({
    name: 'testflight_notes_set',
    description: 'Write the "What to Test" text testers see for a build. Uses the text in the profile unless text is given, and the newest build unless a build number is given.',
    effect: 'draft',
    input: z.object({
      projectDir: projectDirInput,
      text: z.string().optional().describe('Default: testflight.whatToTest from the profile'),
      buildNumber: z.string().optional(),
      locale: z.string().optional().describe("Default: the app's primary language"),
    }),
    handler: async (args, deps) => {
      const profile = loadProfile(expandPath(deps, args.projectDir));
      const whatToTest = (args.text ?? profile.testflight.whatToTest).trim();
      if (!whatToTest) throw new Error('There is no text to write. Pass text, or set testflight.whatToTest in appforge.json.');
      const check = checkText(whatToTest, 'testflight-what-to-test');
      if (!check.ok) throw new Error(`Nothing was changed. ${check.problems.join(' ')} text_check returns a cleaned copy.`);
      const app = await findApp(deps, profile.bundleId);
      const builds = await recentBuilds(deps, app.id, { limit: 20 });
      const build = args.buildNumber ? builds.find((b) => b.buildNumber === args.buildNumber) : builds.find((b) => !b.expired);
      if (!build) throw new Error(args.buildNumber ? `${app.name} has no build ${args.buildNumber} among its recent builds.` : `${app.name} has no builds yet.`);
      const locale = args.locale ?? app.primaryLocale;
      const existing = (
        await listAll<Resource>(deps, 'builds_beta_build_localizations_get_to_many_related', { pathParams: { id: build.id }, query: { limit: 200 } }, 1)
      ).data.find((l) => l.attributes?.locale === locale);
      if (existing) {
        await callOperation(deps, 'beta_build_localizations_update_instance', {
          pathParams: { id: existing.id },
          body: { data: { type: 'betaBuildLocalizations', id: existing.id, attributes: { whatsNew: whatToTest } } },
        });
      } else {
        await callOperation(deps, 'beta_build_localizations_create_instance', {
          body: { data: { type: 'betaBuildLocalizations', attributes: { locale, whatsNew: whatToTest }, relationships: { build: { data: { type: 'builds', id: build.id } } } } },
        });
      }
      return { app: app.name, build: build.buildNumber, locale, whatToTest };
    },
  }),
];

for (const kind of ['private', 'public'] as const) {
  registerDestination(`testflight-${kind}`, async (args, dir, ctx, done) => {
    const opts: TfOptions = { kind, apply: true, testers: args.testers, limit: args.publicLinkLimit, version: args.version, overwriteSignIn: args.overwrite?.includes('signIn') };
    const report = await runTestflight(ctx.deps, dir, opts);
    done.push(...report.done);
    const { state } = report;
    const out: Record<string, unknown> = {
      app: `${state.app.name} (${state.app.bundleId})`,
      to: `testflight-${kind}`,
      ...(state.build ? { version: state.build.version, build: state.build.buildNumber } : {}),
      group: report.groupName,
      done,
      needsYou: report.needsYou,
      blocked: report.blocked,
      notes: report.notes,
      ...(report.publicLink ? { publicLink: report.publicLink } : {}),
    };
    if (report.ready && report.live.length > 0) {
      const tool = kind === 'private' ? 'testflight_private' : 'testflight_public';
      const toolArgs =
        kind === 'private'
          ? { projectDir: args.projectDir, ...(args.testers ? { testers: args.testers } : {}), ...(args.version ? { version: args.version } : {}) }
          : { projectDir: args.projectDir, ...(args.publicLinkLimit ? { limit: args.publicLinkLimit } : {}), ...(args.version ? { version: args.version } : {}) };
      const preview = previewOf(report, kind);
      out[kind === 'private' ? 'invite' : 'publish'] = {
        tool,
        arguments: toolArgs,
        preview,
        ...ctx.confirms.issue(tool, toolArgs, preview),
        instruction: CONFIRM_INSTRUCTION,
      };
      out.next = `Everything is ready. Show the preview to the user; when they agree, call ${tool} with those arguments and the confirm value.`;
    } else if (!state.build && args.ipaPath) {
      out.upload = await offerUpload(args, state.profile.bundleId, ctx);
      out.next = 'There is no build in App Store Connect. Show the upload preview to the user; after the upload and processing (build_status with waitMinutes), call ship again.';
    } else if (report.blocked.length > 0) {
      out.next = 'Deal with what is blocked, then call ship again.';
    } else if (report.needsYou.some((need) => need.holdsSubmit)) {
      out.next = 'Go through "needsYou" with the developer (ask; do not guess facts), then call ship again.';
    } else {
      out.next = `Nothing left to do: build ${state.build?.buildNumber ?? ''} is already with "${report.groupName}".`;
    }
    return out;
  });
}
