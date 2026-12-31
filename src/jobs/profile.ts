import { z } from 'zod';
import { expandPath } from '../core/accounts.js';
import { loadConfig } from '../core/config.js';
import type { Deps } from '../core/deps.js';
import { formatError } from '../core/errors.js';
import { defineTool, type Tool } from '../core/tool.js';
import { profileGaps } from '../profile/gaps.js';
import { loadProfile, profileExists, profilePath, saveProfile } from '../profile/load.js';
import { getContact, loadState, setContact } from '../profile/private.js';
import { buildPrivacySheet, privacyHash } from '../profile/privacy-sheet.js';
import { scanProject, type ProjectScan } from '../profile/scan.js';
import {
  AGE_RATING_QUESTIONS,
  confirmGroup,
  describeGroup,
  fingerprint,
  GROUP_TITLES,
  GROUPS,
  isConfirmed,
  parseProfile,
  type Group,
  type Profile,
} from '../profile/schema.js';
import type { SdkMatch } from '../profile/sdk-table.js';
import { checkText, TEXT_FIELDS } from '../profile/text.js';
import { findApp, findVersion, getAgeRating, getAppInfo, getReviewDetail, listVersions, recentBuilds } from './lookup.js';

const projectDir = z.string().describe("The app's project folder (where app.json or the .xcodeproj lives)");

function purposesFor(kind: SdkMatch['kind']): string[] {
  if (kind === 'analytics') return ['Analytics'];
  if (kind === 'ads') return ['Third-Party Advertising'];
  return ['App Functionality'];
}

/** Adds what the scan found to the profile without touching anything already there. */
function mergeScan(profile: Profile, scan: ProjectScan, notes: string[]): Profile {
  const next: Profile = { ...profile, aiServices: [...profile.aiServices], services: [...profile.services] };
  if (!next.name && scan.name) {
    next.name = scan.name;
    notes.push(`Name ${scan.name} (${scan.sources[0]})`);
  }
  if (next.encryption.usesNonExemptEncryption === null && scan.usesNonExemptEncryption !== undefined) {
    next.encryption = { ...next.encryption, usesNonExemptEncryption: scan.usesNonExemptEncryption };
    notes.push(`Export compliance answer: ${scan.usesNonExemptEncryption ? 'uses' : 'does not use'} non-exempt encryption (${scan.sources[0]})`);
  }
  const known = new Set([...next.aiServices, ...next.services].map((s) => s.name));
  for (const sdk of scan.sdks) {
    if (known.has(sdk.name)) continue;
    known.add(sdk.name);
    const base = {
      name: sdk.name,
      purpose: sdk.purpose,
      dataTypes: sdk.dataTypes,
      purposes: purposesFor(sdk.kind),
      linkedToUser: sdk.linkedToUser,
      usedForTracking: sdk.usedForTracking,
      package: sdk.package,
    };
    if (sdk.kind === 'ai') {
      next.aiServices.push({ ...base, dataSent: '' });
      notes.push(`AI service: ${sdk.name} (${sdk.package})`);
    } else {
      next.services.push(base);
      notes.push(`Service: ${sdk.name} (${sdk.package})`);
    }
  }
  const own = 'This app (from PrivacyInfo.xcprivacy)';
  const manifest = scan.privacyManifest;
  if (manifest && manifest.dataTypes.length > 0 && !known.has(own)) {
    next.services.push({
      name: own,
      purpose: "Data the app's own privacy manifest declares",
      dataTypes: manifest.dataTypes.map((d) => d.type),
      purposes: [...new Set(manifest.dataTypes.flatMap((d) => d.purposes))],
      linkedToUser: manifest.dataTypes.some((d) => d.linkedToUser),
      usedForTracking: manifest.tracking || manifest.dataTypes.some((d) => d.usedForTracking),
    });
    notes.push('Data types from the privacy manifest');
  }
  return next;
}

/** Fills empty profile fields from what App Store Connect already has. */
async function mergeAppStoreConnect(deps: Deps, profile: Profile, notes: string[]): Promise<Profile> {
  const next: Profile = { ...profile };
  const app = await findApp(deps, profile.bundleId);
  if (!next.name && app.name) next.name = app.name;
  if (!next.primaryLocale) {
    next.primaryLocale = app.primaryLocale;
    notes.push(`Primary language ${app.primaryLocale} (App Store Connect)`);
  }
  if (!next.contentRights && (app.contentRights === 'DOES_NOT_USE_THIRD_PARTY_CONTENT' || app.contentRights === 'USES_THIRD_PARTY_CONTENT')) {
    next.contentRights = app.contentRights;
    notes.push('Content rights answer (App Store Connect)');
  }
  if (Object.keys(next.ageRating).length === 0) {
    const info = await getAppInfo(deps, app.id);
    const declaration = info ? await getAgeRating(deps, info.id) : undefined;
    const answers: Record<string, string | boolean> = {};
    for (const q of AGE_RATING_QUESTIONS) {
      const a = declaration?.attributes?.[q];
      if (typeof a === 'string' || typeof a === 'boolean') answers[q] = a;
    }
    if (Object.keys(answers).length > 0) {
      next.ageRating = answers;
      notes.push('Age rating answers (App Store Connect)');
    }
  }
  const version = (await findVersion(deps, app.id, { editable: true })) ?? (await listVersions(deps, app.id))[0];
  const detail = version ? await getReviewDetail(deps, version.id) : undefined;
  const a = detail?.attributes;
  if (a) {
    if (next.signIn.required === null && typeof a.demoAccountRequired === 'boolean') {
      next.signIn = {
        ...next.signIn,
        required: a.demoAccountRequired,
        ...(a.demoAccountRequired && a.demoAccountName ? { demoUsername: String(a.demoAccountName) } : {}),
      };
      notes.push(`Sign-in ${a.demoAccountRequired ? 'needed' : 'not needed'} (App Store Connect)`);
    }
    if (!getContact(loadConfig(deps)) && a.contactFirstName && a.contactLastName && a.contactPhone && a.contactEmail) {
      setContact(deps, {
        firstName: String(a.contactFirstName),
        lastName: String(a.contactLastName),
        phone: String(a.contactPhone),
        email: String(a.contactEmail),
      });
      notes.push('Review contact (App Store Connect), saved outside the project');
    }
  }
  if (next.encryption.usesNonExemptEncryption === null) {
    // The answer given on an earlier build is the best guess for the next one; it still has to be confirmed.
    const answered = (await recentBuilds(deps, app.id, { limit: 20 })).find((b) => b.usesNonExemptEncryption !== undefined);
    if (answered) {
      const uses = answered.usesNonExemptEncryption === true;
      next.encryption = { ...next.encryption, usesNonExemptEncryption: uses };
      notes.push(`Export compliance answer: ${uses ? 'uses' : 'does not use'} non-exempt encryption (build ${answered.buildNumber} in App Store Connect)`);
    }
  }
  return next;
}

function describeUnconfirmed(profile: Profile, groups: readonly Group[]) {
  return groups.map((group) => ({ group, title: GROUP_TITLES[group], facts: describeGroup(profile, group) }));
}

function nextStep(missing: number, unconfirmed: number): string {
  if (missing > 0) {
    return `Ask the developer for the missing facts (do not guess them) and write them into appforge.json. ${unconfirmed > 0 ? 'Then show them the unconfirmed facts and call profile_confirm.' : 'Then call ship.'}`;
  }
  if (unconfirmed > 0) return 'Show the unconfirmed facts to the developer, then call profile_confirm.';
  return 'The profile is ready. Call ship.';
}

/** Why a group cannot be confirmed yet, or undefined when it can. */
function notConfirmable(profile: Profile, group: Group): string | undefined {
  switch (group) {
    case 'aiServices': {
      const blank = profile.aiServices.find((s) => !s.dataSent.trim());
      return blank ? `What data ${blank.name} receives is not filled in.` : undefined;
    }
    case 'encryption':
      return profile.encryption.usesNonExemptEncryption === null ? 'The export compliance question is not answered yet.' : undefined;
    case 'ageRating': {
      const n = AGE_RATING_QUESTIONS.filter((q) => profile.ageRating[q] === undefined).length;
      return n > 0 ? `${n} age rating questions are not answered yet.` : undefined;
    }
    case 'signIn':
      if (profile.signIn.required === null) return 'Whether reviewers need to sign in is not answered yet.';
      return profile.signIn.required && !profile.signIn.demoUsername ? 'The demo account username is not set.' : undefined;
    case 'services':
      return undefined;
  }
}

/** Drafts appforge.json for a project, or adds what is new to the one it has. */
export async function initProfile(deps: Deps, dir: string, givenBundleId?: string) {
  const scan = scanProject(dir);
  const notes: string[] = [];
  const created = !profileExists(dir);
  let profile: Profile;
  if (created) {
    const bundleId = givenBundleId ?? scan.bundleId;
    if (!bundleId) {
      throw new Error(`I could not find the bundle ID in ${dir}. Pass bundleId.`);
    }
    notes.push(`Bundle ID ${bundleId} (${givenBundleId ? 'given' : scan.sources[0]})`);
    profile = parseProfile({ bundleId }, profilePath(dir));
  } else {
    profile = loadProfile(dir);
  }
  profile = mergeScan(profile, scan, notes);
  let appStoreConnect = 'checked';
  try {
    profile = await mergeAppStoreConnect(deps, profile, notes);
  } catch (err) {
    appStoreConnect = `not checked: ${formatError(err)}`;
  }
  saveProfile(dir, profile);
  const gaps = profileGaps(profile, loadConfig(deps), deps);
  return {
    wrote: profilePath(dir),
    created,
    [created ? 'found' : 'added']: notes,
    appStoreConnect,
    missing: gaps.missing,
    unconfirmed: gaps.unconfirmed,
    next: nextStep(gaps.missing.length, gaps.unconfirmed.length),
  };
}

const confirmInput = z.object({
  projectDir,
  groups: z.array(z.enum(GROUPS)).min(1).optional().describe('Default: every group not yet confirmed'),
});

function groupsToConfirm(profile: Profile, wanted: readonly Group[] | undefined): Group[] {
  const groups = wanted ? GROUPS.filter((g) => wanted.includes(g)) : GROUPS.filter((g) => !isConfirmed(profile, g));
  if (groups.length === 0) throw new Error('Every group in this profile is already confirmed.');
  for (const g of groups) {
    const why = notConfirmable(profile, g);
    if (why) throw new Error(`${GROUP_TITLES[g]} cannot be confirmed yet: ${why} Fill it in appforge.json first.`);
  }
  return groups;
}

export const profileTools: Tool[] = [
  defineTool({
    name: 'profile_init',
    description:
      "Draft or refresh an app's profile (appforge.json in its project folder) so later tools can fill in App Store Connect without asking. Reads the project (app.json or app.config, Info.plist, the privacy manifest, package.json, Podfile.lock), recognises common SDKs, and takes what App Store Connect already has. Never runs project code. On an existing profile it only adds what is new. Everything it finds stays unconfirmed until the developer confirms it.",
    effect: 'local',
    input: z.object({
      projectDir,
      bundleId: z.string().optional().describe('Only needed when it cannot be found in the project'),
    }),
    handler: async (args, deps) => initProfile(deps, expandPath(deps, args.projectDir), args.bundleId),
  }),
  defineTool({
    name: 'profile_check',
    description:
      "List what an app's profile still needs: missing facts, and facts found by scanning that the developer has not confirmed. Unconfirmed facts are never written to Apple.",
    effect: 'read',
    input: z.object({ projectDir }),
    handler: async (args, deps) => {
      const profile = loadProfile(expandPath(deps, args.projectDir));
      const gaps = profileGaps(profile, loadConfig(deps), deps);
      return {
        app: profile.name ?? profile.bundleId,
        bundleId: profile.bundleId,
        ready: gaps.missing.length === 0 && gaps.unconfirmed.length === 0,
        missing: gaps.missing,
        unconfirmed: describeUnconfirmed(profile, gaps.unconfirmed),
        next: nextStep(gaps.missing.length, gaps.unconfirmed.length),
      };
    },
  }),
  defineTool({
    name: 'profile_confirm',
    description:
      "Mark groups of profile facts (AI services, other services, export compliance, age rating, sign-in) as confirmed by the developer. The first call returns the facts in plain words; show them to the developer and ask if they are right. Needed once per group, and again only when the facts change.",
    effect: 'local',
    confirmFirst: true,
    input: confirmInput,
    // The confirm holds only while these facts are unchanged: defineTool compares the preview again before the handler runs.
    preview: async (args, deps) => {
      const profile = loadProfile(expandPath(deps, args.projectDir));
      const confirms = describeUnconfirmed(profile, groupsToConfirm(profile, args.groups));
      return { confirms, note: 'Show these to the developer and ask if they are right before confirming.' };
    },
    handler: async (args, deps) => {
      const dir = expandPath(deps, args.projectDir);
      let profile = loadProfile(dir);
      const groups = groupsToConfirm(profile, args.groups);
      for (const g of groups) profile = confirmGroup(profile, g);
      saveProfile(dir, profile);
      return { confirmed: groups, stillUnconfirmed: GROUPS.filter((g) => !isConfirmed(profile, g)) };
    },
  }),
  defineTool({
    name: 'text_check',
    description:
      'Check text before it goes into an App Store Connect field or a reply to App Review: the character limit for that field (4,000 for review notes and replies) and plain text only, since Apple shows markdown marks literally. Returns the problems and a cleaned copy. Run every reply to a rejection through this before giving it to the developer to paste.',
    effect: 'read',
    input: z.object({ text: z.string(), field: z.enum(TEXT_FIELDS) }),
    handler: async (args) => checkText(args.text, args.field),
  }),
  defineTool({
    name: 'privacy_sheet',
    description:
      "The App Privacy answers for an app, laid out in the order of Apple's form, ready to enter by hand in App Store Connect (Apple's API cannot set them). Built from the services in the profile.",
    effect: 'read',
    input: z.object({ projectDir }),
    handler: async (args, deps) => {
      const profile = loadProfile(expandPath(deps, args.projectDir));
      const sheet = buildPrivacySheet(profile);
      const unconfirmed = (['aiServices', 'services'] as const).filter((g) => !isConfirmed(profile, g));
      return {
        ...sheet,
        changedSinceLastSubmission: loadState(deps).privacy?.[profile.bundleId] !== privacyHash(profile),
        unconfirmed,
        ...(unconfirmed.length > 0
          ? { note: 'Some of the services behind these answers are not confirmed by the developer yet. Confirm them with profile_confirm before relying on this sheet.' }
          : {}),
      };
    },
  }),
  defineTool({
    name: 'contact_set',
    description:
      'Save the contact App Review should use (name, phone, email). Kept in the private config on this computer, never in the app project, and reused for every app.',
    effect: 'local',
    input: z.object({
      firstName: z.string().min(1),
      lastName: z.string().min(1),
      phone: z.string().min(5).describe('With country code, such as +44 20 7946 0000'),
      email: z.email(),
    }),
    handler: async (args, deps) => {
      setContact(deps, args);
      return { saved: true, usedFor: 'App Review and TestFlight beta review contact details' };
    },
  }),
];
