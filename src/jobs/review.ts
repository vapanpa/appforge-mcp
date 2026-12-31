import { basename } from 'node:path';
import { z } from 'zod';
import { callOperation, listAll } from '../api/op.js';
import { sendFile } from '../api/upload.js';
import { expandPath } from '../core/accounts.js';
import { configPath, loadConfig } from '../core/config.js';
import type { Deps } from '../core/deps.js';
import { defineTool, type Tool } from '../core/tool.js';
import { profileGaps } from '../profile/gaps.js';
import { loadProfile, saveProfile } from '../profile/load.js';
import { aiServicesNotMentioned, buildReviewNotes } from '../profile/notes.js';
import { getContact, getDemoPassword, loadState, saveState } from '../profile/private.js';
import { fingerprint, GROUP_TITLES, GROUPS, isConfirmed } from '../profile/schema.js';
import { checkText } from '../profile/text.js';
import {
  betaStateOf,
  EDITABLE_STATES,
  findApp,
  getReviewDetail,
  listVersions,
  orNone,
  recentBuilds,
  stateWords,
  type AppRef,
  type Resource,
} from './lookup.js';
import { gameCenterLeftBehind } from './extras.js';
import { appInput, openSubmissions, optionalProjectDir, projectDirInput, resolveApp } from './release.js';

/** What the App Review Guidelines sections are about, for the numbers Apple quotes most. */
const GUIDELINES: Record<string, string> = {
  '1': 'Safety.',
  '1.1': 'Safety: Objectionable Content.',
  '1.2': 'Safety: User-Generated Content. Apps with user content need filtering, reporting, blocking and contact details.',
  '1.4': 'Safety: Physical Harm.',
  '1.5': 'Safety: Developer Information. The support URL and contact details must work.',
  '2': 'Performance.',
  '2.1': 'Performance: App Completeness. Apple could not finish the review: missing information, a crash, or something it could not reach.',
  '2.2': 'Performance: Beta Testing. Demo, beta or trial builds do not belong on the App Store.',
  '2.3': 'Performance: Accurate Metadata. The listing, screenshots and previews must match what the app does.',
  '2.4': 'Performance: Hardware Compatibility.',
  '2.5': 'Performance: Software Requirements. Public APIs only; no downloading code that changes what the app does.',
  '3': 'Business.',
  '3.1': 'Business: Payments.',
  '3.1.1': 'Business: In-App Purchase. Digital content and features must be sold through in-app purchase.',
  '3.1.2': 'Business: Subscriptions. Terms, price and what the user gets must be clear before purchase.',
  '3.2': 'Business: Other Business Model Issues.',
  '4': 'Design.',
  '4.1': 'Design: Copycats.',
  '4.2': 'Design: Minimum Functionality. The app must do more than a website or a simple wrapper.',
  '4.3': 'Design: Spam. Too similar to other apps, or to another app from the same developer.',
  '4.8': 'Design: Login Services. Apps using third-party sign-in must offer an equivalent privacy-preserving option.',
  '5': 'Legal.',
  '5.1': 'Legal: Privacy.',
  '5.1.1': 'Privacy: Data Collection and Storage. Privacy policy, permission prompts with clear purpose text, account deletion, no forced sign-in for features that do not need it.',
  '5.1.2': 'Privacy: Data Use and Sharing. What the app does with data must match its App Privacy answers and its permission prompts.',
  '5.2': 'Legal: Intellectual Property.',
  '5.6': 'Legal: Developer Code of Conduct.',
};

function aboutGuideline(number: string): string {
  let key = number.replace(/\(.*\)$/, '');
  for (;;) {
    const found = GUIDELINES[key];
    if (found) return found;
    if (!key.includes('.')) return 'See the App Review Guidelines for this section.';
    key = key.slice(0, key.lastIndexOf('.'));
  }
}

const ATTENTION_STATES = ['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'];

async function reviewTarget(deps: Deps, app: AppRef) {
  const version = (await listVersions(deps, app.id)).find((v) => EDITABLE_STATES.includes(v.state));
  if (!version) throw new Error(`${app.name} has no version open for editing.`);
  return version;
}

/** Wording App Review uses when it wants to watch the app being used. */
const RECORDING_ASKED = /screen[\s-]?record|demo(?:nstration)?\s+video|video\s+(?:recording|demo|that|showing|of)\b|recording\s+(?:of|that|showing|captured)\b/i;
const RECORDING_HOW = [
  "Record what Apple's message lists, in that order, starting from opening the app. Apple usually wants a real device, not a simulator: on an iPhone, add Screen Recording to Control Center.",
  'Do not type a password on camera: the keyboard shows each character as it is typed. Sign in before recording, or use Face ID or a saved password.',
  'Keep private things off screen: the share sheet shows real contacts, and notifications can appear. Switch on Do Not Disturb first.',
  'If something cannot be shown, such as an ad that does not fill before launch, say so in the reply.',
  'Attach it with review_attachment_add, which puts it in the App Review information of the version, and say in the reply that it is there. It can also be attached to the reply itself in App Store Connect.',
];

const resubmitInput = z.object({
  app: appInput,
  projectDir: optionalProjectDir,
  newBuild: z.boolean().optional().describe('Swap in the newest processed build of the same version first. Leave out when only text, screenshots or notes changed'),
});

async function resubmitPlan(deps: Deps, args: z.infer<typeof resubmitInput>) {
  const app = await resolveApp(deps, args);
  const submission = (await openSubmissions(deps, app.id, ['UNRESOLVED_ISSUES']))[0];
  if (!submission) throw new Error(`${app.name} has no rejected submission waiting. To submit a version, use ship.`);
  const version = await reviewTarget(deps, app);
  const attached = await orNone(callOperation(deps, 'app_store_versions_build_get_to_one_related', { pathParams: { id: version.id } }));
  const attachedId = attached?.body?.data?.id as string | undefined;
  const attachedNumber = String(attached?.body?.data?.attributes?.version ?? 'unknown');
  let swapTo: { id: string; buildNumber: string } | undefined;
  if (args.newBuild) {
    const newest = (await recentBuilds(deps, app.id, { version: version.versionString })).find((b) => !b.expired && b.state === 'VALID');
    if (!newest || newest.id === attachedId) {
      throw new Error(
        `There is no processed build of ${version.versionString} newer than build ${attachedNumber}. Upload the fixed build and wait for it to process (build_status), then try again.`,
      );
    }
    if (newest.usesNonExemptEncryption === undefined) {
      throw new Error(`Build ${newest.buildNumber} has no export compliance answer yet. Run compliance_set first, then try again.`);
    }
    swapTo = newest;
  }
  return { app, submission, version, attachedNumber, swapTo };
}

export const reviewTools: Tool[] = [
  defineTool({
    name: 'review_status',
    description:
      'The quick "is anything stuck" check across every app on the account: each version\'s state, anything with App Review, and a list of what needs attention (rejections, unresolved issues, approved versions waiting to be released).',
    effect: 'read',
    input: z.object({}),
    handler: async (_args, deps) => {
      const { data } = await listAll<Resource>(deps, 'apps_get_collection', { query: { limit: 200, sort: 'name' } }, 5);
      const apps = [];
      const needsAttention: string[] = [];
      for (const a of data) {
        const name = String(a.attributes?.name ?? '');
        const versions = (await listVersions(deps, a.id)).filter((v) => v.state !== 'REPLACED_WITH_NEW_VERSION').slice(0, 3);
        const submissions = await openSubmissions(deps, a.id, ['UNRESOLVED_ISSUES', 'IN_REVIEW', 'WAITING_FOR_REVIEW']);
        const order = ['UNRESOLVED_ISSUES', 'IN_REVIEW', 'WAITING_FOR_REVIEW'];
        const submission = [...submissions].sort((x, y) => order.indexOf(String(x.attributes?.state)) - order.indexOf(String(y.attributes?.state)))[0];
        let flagged = false;
        for (const v of versions) {
          if (ATTENTION_STATES.includes(v.state)) {
            needsAttention.push(`${name} ${v.versionString}: ${stateWords(v.state)}. Paste Apple's message into review_reply_prepare.`);
            flagged = true;
          } else if (v.state === 'PENDING_DEVELOPER_RELEASE') {
            needsAttention.push(`${name} ${v.versionString}: approved and waiting for you to release it (release_now).`);
          }
        }
        if (!flagged && submission?.attributes?.state === 'UNRESOLVED_ISSUES') {
          needsAttention.push(`${name}: App Review has unresolved issues. Paste Apple's message into review_reply_prepare.`);
        }
        const leftBehind = await gameCenterLeftBehind(deps, a.id, versions);
        if (leftBehind) needsAttention.push(`${name}: ${leftBehind}`);
        const newest = (await recentBuilds(deps, a.id, { limit: 1 }))[0];
        const beta = newest && !newest.expired && newest.state === 'VALID' ? await betaStateOf(deps, newest.id) : undefined;
        const betaWorthSaying = beta !== undefined && ['WAITING_FOR_BETA_REVIEW', 'IN_BETA_REVIEW', 'BETA_REJECTED'].includes(beta);
        if (beta === 'BETA_REJECTED') {
          needsAttention.push(`${name} build ${newest!.buildNumber}: rejected in TestFlight beta review. Open the build in App Store Connect to read why.`);
        }
        apps.push({
          app: name,
          bundleId: String(a.attributes?.bundleId ?? ''),
          versions: versions.map((v) => ({ version: v.versionString, state: stateWords(v.state) })),
          ...(submission ? { submission: stateWords(String(submission.attributes?.state ?? '')) } : {}),
          ...(betaWorthSaying ? { testflight: `build ${newest!.buildNumber}: ${stateWords(beta)}` } : {}),
        });
      }
      const count = `${apps.length} app${apps.length === 1 ? '' : 's'} checked.`;
      return {
        apps,
        needsAttention,
        summary: needsAttention.length === 0 ? `${count} Nothing needs attention.` : `${count} ${needsAttention.length} need${needsAttention.length === 1 ? 's' : ''} attention.`,
      };
    },
  }),
  defineTool({
    name: 'review_reply_prepare',
    description:
      "Start here when App Review rejects an app or asks for information. Paste Apple's message: this picks out the guideline numbers and the questions asked, and returns the facts from the app's profile that answer them, what the profile cannot answer, and the rules for the reply (plain text, 4,000 characters). Apple's API cannot read or post Resolution Center messages, so the message is pasted in and the reply is pasted back by the developer.",
    effect: 'read',
    input: z.object({ projectDir: projectDirInput, message: z.string().min(1).describe("Apple's message, pasted as it is") }),
    handler: async (args, deps) => {
      const profile = loadProfile(expandPath(deps, args.projectDir));
      const numbers = [...new Set([...args.message.matchAll(/Guideline\s+(\d+(?:\.\d+){0,3}(?:\([a-z0-9]+\))?)/gi)].map((m) => m[1]!))];
      const questions = args.message
        .split('\n')
        .map((line) => line.trim().replace(/^(?:\d+[.)]|[-•*])\s*/, ''))
        .filter((line) => line.endsWith('?'));
      const gaps = profileGaps(profile, loadConfig(deps), deps);
      const alsoCheck: string[] = [];
      for (const number of numbers) {
        if (number.startsWith('5.1')) alsoCheck.push(`Guideline ${number} is about App Privacy: compare privacy_sheet with what is entered in App Store Connect.`);
        else if (number.startsWith('2.3')) alsoCheck.push(`Guideline ${number} is about the listing: compare listing_get and the screenshots with what the app really does.`);
        else if (number.startsWith('3.1')) alsoCheck.push(`Guideline ${number} is about purchases: check with app_overview that every purchase the build offers was submitted with it.`);
        else if (number.startsWith('2.1') && profile.signIn.required) alsoCheck.push('Guideline 2.1 often means the reviewer could not sign in: check the demo account still works.');
      }
      const { required, demoUsername } = profile.signIn;
      const wantsRecording = RECORDING_ASKED.test(args.message);
      return {
        app: profile.name ?? profile.bundleId,
        guidelines: numbers.map((number) => ({ number, about: aboutGuideline(number) })),
        questions,
        facts: {
          whatTheAppDoes: profile.about.summary,
          features: profile.about.features,
          signIn:
            required === null
              ? 'Not answered in the profile.'
              : required
                ? `Sign-in is needed. Demo account username: ${demoUsername ?? 'not set'}. The password is in the private config and is never shown here.`
                : 'No sign-in is needed.',
          aiServices: profile.aiServices.map((s) => ({ name: s.name, usedFor: s.purpose, dataItReceives: s.dataSent })),
          otherServices: profile.services.map((s) => ({ name: s.name, usedFor: s.purpose, collects: s.dataTypes, linkedToUser: s.linkedToUser, usedForTracking: s.usedForTracking })),
          encryption: profile.encryption,
          ...(profile.reviewNotes ? { otherNotes: profile.reviewNotes } : {}),
        },
        missing: gaps.missing.filter((m) => m.neededFor.includes('app-store')).map((m) => m.what),
        unconfirmed: GROUPS.filter((g) => !isConfirmed(profile, g)).map((g) => GROUP_TITLES[g]),
        alsoCheck,
        ...(wantsRecording ? { recording: { asked: true, madeBy: 'the developer: appforge cannot record the app', how: RECORDING_HOW } } : {}),
        reply: {
          limit: 4000,
          plainTextOnly: true,
          postedBy: 'the developer, by hand',
          how: [
            'Answer each question in the order Apple asked, using only the facts here. Ask the developer for anything these facts do not cover; do not guess.',
            'If Apple asks about AI services, list every one in facts.aiServices with the data it receives.',
            'Write plain text: no markdown, since Apple shows the marks literally. Keep it under 4,000 characters.',
            'Run the draft through text_check with field "review-reply" and give the developer the cleaned copy.',
            'The developer pastes it into App Store Connect, in the App Review message thread for this submission.',
          ],
        },
        afterReply: [
          'If only text, screenshots or review notes need to change: fix them (listing_set, screenshots_upload, review_notes_set), then review_resubmit.',
          'If the app itself needs a fix: ship it in a new build, not over the air, because the reviewer runs the build they were sent. Then review_resubmit with newBuild: true.',
        ],
      };
    },
  }),
  defineTool({
    name: 'review_attachment_add',
    description:
      'Attach a file to the App Review information of the version that is open for editing, where the reviewer finds it: a screen recording Apple asked for, a demo video, a document. Recording the app is up to the developer; this sends the finished file. It cannot attach to a reply in the App Review message thread, which Apple keeps to its website.',
    effect: 'draft',
    input: z.object({
      app: appInput,
      projectDir: optionalProjectDir,
      file: z.string().describe('Path of the file to attach, such as the screen recording'),
    }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const version = (await listVersions(deps, app.id)).find((v) => EDITABLE_STATES.includes(v.state));
      if (!version) {
        throw new Error(
          `${app.name} has no version open for editing, and the App Review information can only be changed while one is. If Apple is waiting for a reply, attach the file to the reply in App Store Connect instead.`,
        );
      }
      const detail = await getReviewDetail(deps, version.id);
      if (!detail) throw new Error(`Version ${version.versionString} has no App Review information yet. Run review_notes_set first, then attach the file.`);
      const where = `App Review information of version ${version.versionString}`;
      const existing = await listAll<Resource>(deps, 'app_store_review_details_app_store_review_attachments_get_to_many_related', { pathParams: { id: detail.id }, query: { limit: 50 } }, 1);
      const name = basename(expandPath(deps, args.file));
      const same = existing.data.find((a) => a.attributes?.fileName === name);
      if (same) {
        throw new Error(
          `${name} is already attached to the ${where}. Rename the file, or remove the old one first with asc_call and app_store_review_attachments_delete_instance (id ${same.id}).`,
        );
      }
      const sent = await sendFile(deps, {
        operation: 'app_store_review_attachments_create_instance',
        file: args.file,
        body: { data: { type: 'appStoreReviewAttachments', relationships: { appStoreReviewDetail: { data: { type: 'appStoreReviewDetails', id: detail.id } } } } },
      });
      return {
        attached: sent.uploaded,
        bytes: sent.bytes,
        to: where,
        state: sent.state,
        ...(sent.problem ? { problem: sent.problem } : {}),
        attachments: [...existing.data.map((a) => String(a.attributes?.fileName ?? a.id)), sent.uploaded],
        next: 'Say in your reply or in the review notes that it is attached, so the reviewer looks for it. Then review_resubmit.',
      };
    },
  }),
  defineTool({
    name: 'review_notes_set',
    description:
      "Write the App Review information on the version that is open for editing: the review notes, the contact, and the sign-in details. Without text it writes the standard notes assembled from the profile (what the app does, how to reach each feature, sign-in, every AI service and the data it receives). With text it writes that instead, after checking it is plain text within 4,000 characters and names every AI service, and remembers it in the profile.",
    effect: 'draft',
    input: z.object({
      projectDir: projectDirInput,
      text: z.string().optional().describe('Your own notes, instead of the standard ones'),
      useStandard: z.boolean().optional().describe('Go back to the standard notes and forget the custom text'),
      overwriteSignIn: z.boolean().optional().describe("Replace a different demo account already in App Store Connect with the profile's"),
    }),
    handler: async (args, deps) => {
      const dir = expandPath(deps, args.projectDir);
      let profile = loadProfile(dir);
      let notes: string;
      if (args.text !== undefined) {
        const check = checkText(args.text, 'review-notes');
        if (!check.ok) throw new Error(`Nothing was changed. ${check.problems.join(' ')} text_check returns a cleaned copy.`);
        notes = args.text.trim();
      } else {
        if (args.useStandard) {
          const { customReviewNotes: _dropped, ...rest } = profile;
          profile = rest as typeof profile;
        }
        const custom = typeof profile.customReviewNotes === 'string' ? profile.customReviewNotes.trim() : '';
        if (!custom) {
          const open = (['aiServices', 'services', 'signIn'] as const).filter((g) => !isConfirmed(profile, g) || (g === 'signIn' && profile.signIn.required === null));
          if (open.length > 0) {
            throw new Error(
              `Nothing was changed. The standard notes are built from the profile, and these facts are not confirmed yet: ${open.map((g) => GROUP_TITLES[g]).join(', ')}. Run profile_confirm first, or pass your own text.`,
            );
          }
          const lacking = [
            ...(profile.about.summary.trim() ? [] : ['what the app does (about.summary)']),
            ...(profile.about.features.length ? [] : ['how to reach each feature (about.features)']),
            ...profile.aiServices.filter((s) => !s.dataSent.trim()).map((s) => `what data ${s.name} receives`),
          ];
          if (lacking.length > 0) throw new Error(`Nothing was changed. The profile is missing ${lacking.join(', ')}. Fill it in appforge.json, or pass your own text.`);
        }
        notes = custom || buildReviewNotes(profile);
        const check = checkText(notes, 'review-notes');
        if (!check.ok) throw new Error(`Nothing was changed. The standard notes are not usable: ${check.problems.join(' ')} Shorten about.features or reviewNotes in appforge.json.`);
      }
      const unmentioned = aiServicesNotMentioned(profile, notes);
      if (unmentioned.length > 0) {
        throw new Error(`Nothing was changed. The notes do not mention ${unmentioned.join(', ')}. App Review asks about every AI service and the data it receives.`);
      }

      const app = await findApp(deps, profile.bundleId);
      const version = await reviewTarget(deps, app);
      const existing = await getReviewDetail(deps, version.id);
      const detail = existing?.attributes ?? {};
      const config = loadConfig(deps);
      const attributes: Record<string, unknown> = { notes };
      const wrote = ['review notes'];
      const kept: string[] = [];
      const contact = getContact(config);
      if (detail.contactEmail) kept.push('contact (already in App Store Connect)');
      else if (contact) {
        Object.assign(attributes, { contactFirstName: contact.firstName, contactLastName: contact.lastName, contactPhone: contact.phone, contactEmail: contact.email });
        wrote.push('contact');
      } else kept.push('contact (none saved: run contact_set)');
      const password = getDemoPassword(config, profile.bundleId);
      const ascName = detail.demoAccountRequired === true && typeof detail.demoAccountName === 'string' && detail.demoAccountName ? detail.demoAccountName : undefined;
      const wantedName = profile.signIn.required ? profile.signIn.demoUsername : undefined;
      if (profile.signIn.required === null || !isConfirmed(profile, 'signIn')) {
        kept.push('sign-in details (not confirmed in the profile yet)');
      } else if (detail.demoAccountRequired === true && ascName !== wantedName && !args.overwriteSignIn) {
        // Never replace what is already with Apple without being told to.
        kept.push(
          `sign-in details (App Store Connect has demo account ${ascName ?? 'required'}, the profile has ${wantedName ?? 'no sign-in'}: pass overwriteSignIn: true to replace it)`,
        );
      } else {
        if (profile.signIn.required && ascName !== wantedName && !password) {
          throw new Error(
            `Nothing was changed. The demo account password for ${wantedName ?? 'the demo account'} is not in the private config, so the new account would be left with the old password. Type it by hand into ${configPath(deps)} as "demoPasswords": { "${profile.bundleId}": "..." }.`,
          );
        }
        attributes.demoAccountRequired = profile.signIn.required;
        if (profile.signIn.required) {
          if (profile.signIn.demoUsername) attributes.demoAccountName = profile.signIn.demoUsername;
          if (password) attributes.demoAccountPassword = password;
        }
        wrote.push('sign-in details');
      }

      if (existing) {
        await callOperation(deps, 'app_store_review_details_update_instance', {
          pathParams: { id: existing.id },
          body: { data: { type: 'appStoreReviewDetails', id: existing.id, attributes } },
        });
      } else {
        await callOperation(deps, 'app_store_review_details_create_instance', {
          body: { data: { type: 'appStoreReviewDetails', attributes, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } },
        });
      }
      if (args.text !== undefined) profile = { ...profile, customReviewNotes: notes };
      if (args.text !== undefined || args.useStandard) saveProfile(dir, profile);
      const state = loadState(deps);
      saveState(deps, {
        ...state,
        notesWritten: { ...(state.notesWritten as Record<string, string> | undefined), [profile.bundleId]: fingerprint(notes) },
        ...(attributes.demoAccountPassword && password ? { demoPasswordSent: fingerprint([version.id, password]) } : {}),
      });
      return { app: app.name, version: version.versionString, wrote, kept, notesLength: notes.length };
    },
  }),
  defineTool({
    name: 'review_resubmit',
    description:
      'Send a rejected submission back to App Review after the fix. With newBuild it first swaps in the newest processed build of the same version; without it the same build goes back (for fixes to text, screenshots or notes). Reply to any questions from App Review in App Store Connect first.',
    effect: 'live',
    input: resubmitInput,
    preview: async (args, deps) => {
      const plan = await resubmitPlan(deps, args);
      return {
        resubmits: `${plan.app.name} ${plan.version.versionString} to App Review`,
        build: plan.swapTo ? `new build ${plan.swapTo.buildNumber}, replacing build ${plan.attachedNumber}` : `the same build (${plan.attachedNumber})`,
        note: 'If App Review asked questions, the developer should have replied in App Store Connect before this.',
      };
    },
    handler: async (args, deps) => {
      const plan = await resubmitPlan(deps, args);
      if (plan.swapTo) {
        await callOperation(deps, 'app_store_versions_build_update_to_one_relationship', {
          pathParams: { id: plan.version.id },
          body: { data: { type: 'builds', id: plan.swapTo.id } },
        });
      }
      let sent;
      try {
        sent = await callOperation(deps, 'review_submissions_update_instance', {
          pathParams: { id: plan.submission.id },
          body: { data: { type: 'reviewSubmissions', id: plan.submission.id, attributes: { submitted: true } } },
        });
      } catch (err) {
        throw new Error(
          `Apple did not accept the resubmission${plan.swapTo ? ` (build ${plan.swapTo.buildNumber} is attached now)` : ''}: ${err instanceof Error ? err.message : String(err)} If it says the submission cannot be changed, withdraw it with release_cancel and submit again with ship.`,
        );
      }
      return {
        resubmitted: `${plan.app.name} ${plan.version.versionString}`,
        build: plan.swapTo?.buildNumber ?? plan.attachedNumber,
        state: stateWords(String(sent.body.data?.attributes?.state ?? 'WAITING_FOR_REVIEW')),
      };
    },
  }),
];
