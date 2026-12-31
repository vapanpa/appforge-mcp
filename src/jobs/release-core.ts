/**
 * The App Store release engine: reads where an app stands, works out what can
 * be filled in from the profile, what needs the developer, and what Apple
 * would refuse. release_check, release_prepare, release_submit and ship all
 * run on it.
 */
import { callOperation, listAll } from '../api/op.js';
import { loadConfig } from '../core/config.js';
import type { Deps } from '../core/deps.js';
import { loadProfile, saveProfile } from '../profile/load.js';
import { aiServicesNotMentioned, expectedReviewNotes } from '../profile/notes.js';
import { getContact, getDemoPassword, loadState, saveState } from '../profile/private.js';
import { buildPrivacySheet, privacyHash } from '../profile/privacy-sheet.js';
import {
  AGE_RATING_QUESTIONS,
  fingerprint,
  GROUP_TITLES,
  isConfirmed,
  type Group,
  type Profile,
} from '../profile/schema.js';
import { checkText, FIELD_LIMITS } from '../profile/text.js';
import { configPath } from '../core/config.js';
import { gameCenterOnVersion, listGameCenter, readyGameCenter, unsentGroupVersions, type GameCenterItem } from './extras.js';
import type { ReviewItem } from './submission.js';
import {
  EDITABLE_STATES,
  findApp,
  getAgeRating,
  getAppInfo,
  getReviewDetail,
  IN_REVIEW_STATES,
  listVersions,
  orNone,
  recentBuilds,
  stateWords,
  type AppRef,
  type BuildInfo,
  type Resource,
  type VersionRef,
  sameVersion,
  appInfoEditable,
} from './lookup.js';

export const CONFLICT_KEYS = ['ageRating', 'encryption', 'contentRights', 'releaseType', 'reviewNotes', 'signIn'] as const;
export type ConflictKey = (typeof CONFLICT_KEYS)[number];

export interface ReleaseOptions {
  /** Make the draft-level fills. Without it, only report. */
  apply: boolean;
  privacyUpdated?: boolean;
  overwrite?: readonly ConflictKey[];
  adopt?: readonly ConflictKey[];
  renameVersion?: boolean;
  version?: string;
}

export interface Need {
  what: string;
  how: string;
  /** True when the submission waits for this. */
  holdsSubmit: boolean;
  [extra: string]: unknown;
}

export interface Purchase {
  kind: 'iap' | 'subscription';
  id: string;
  name: string;
  productId: string;
  state: string;
  /** For a subscription: the group it belongs to. */
  group?: { id: string; name: string };
}

export interface ReleaseState {
  profile: Profile;
  app: AppRef;
  builds: BuildInfo[];
  build?: BuildInfo;
  versions: VersionRef[];
  version?: VersionRef;
  liveVersion?: VersionRef;
  attachedBuildId?: string;
  localizations: Resource[];
  appInfoLocalizations: Resource[];
  ageRating?: Resource;
  /** False while the only app info belongs to the live version: its age rating cannot be written yet. */
  appInfoEditable: boolean;
  reviewDetail?: Resource;
  /** Screenshot counts per device slot for the language checked. */
  screenshots: Record<string, number>;
  screenshotLocale?: string;
  purchases: Purchase[];
  /** Versions of subscription groups that App Review has not seen, for the subscriptions that are ready to submit. */
  groupVersions: ReviewItem[];
  /** Absent for an app that does not use Game Center. */
  gameCenter?: GameCenterItem[];
  /** Whether Game Center is switched on for the version being prepared; absent when it was never set up on it. */
  gameCenterOn?: boolean;
  price: 'set' | 'missing' | 'unknown';
  availability: 'set' | 'missing';
  phasedRelease?: Resource;
}

interface Fix {
  will: string;
  did: string;
  /** Absent when it can only run once an earlier fix has been made. */
  run?: () => Promise<void>;
}

interface Plan {
  fixes: Fix[];
  needs: Need[];
  blocked: string[];
  notes: string[];
}

export interface ReleaseReport {
  state: ReleaseState;
  done: string[];
  wouldDo: string[];
  needsYou: Need[];
  blocked: string[];
  notes: string[];
  /** Nothing blocked, nothing holding, nothing left to fill. */
  ready: boolean;
}

const LIVE = ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'];
const APPROVED_NOT_LIVE = ['PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'PROCESSING_FOR_APP_STORE'];
const n = (value: number) => value.toLocaleString('en-US');
const has = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export function releaseTypeFor(profile: Profile): 'MANUAL' | 'AFTER_APPROVAL' {
  return profile.release === 'manual' ? 'MANUAL' : 'AFTER_APPROVAL';
}

function releaseWords(profile: Profile): string {
  if (profile.release === 'manual') return 'released by hand after approval';
  return profile.release === 'phased'
    ? 'released automatically after approval, phased over 7 days'
    : 'released automatically after approval';
}

export async function listPurchases(deps: Deps, appId: string): Promise<Purchase[]> {
  const purchases: Purchase[] = [];
  const iaps = await listAll<Resource>(deps, 'apps_in_app_purchases_v2_get_to_many_related', {
    pathParams: { id: appId },
    query: { limit: 200 },
  }, 2);
  for (const p of iaps.data) {
    purchases.push({ kind: 'iap', id: p.id, name: String(p.attributes?.name ?? ''), productId: String(p.attributes?.productId ?? ''), state: String(p.attributes?.state ?? '') });
  }
  const groups = await listAll<Resource>(deps, 'apps_subscription_groups_get_to_many_related', {
    pathParams: { id: appId },
    query: { limit: 50 },
  }, 2);
  for (const g of groups.data) {
    const subs = await listAll<Resource>(deps, 'subscription_groups_subscriptions_get_to_many_related', {
      pathParams: { id: g.id },
      query: { limit: 200 },
    }, 2);
    for (const s of subs.data) {
      purchases.push({
        kind: 'subscription',
        id: s.id,
        name: String(s.attributes?.name ?? ''),
        productId: String(s.attributes?.productId ?? ''),
        state: String(s.attributes?.state ?? ''),
        group: { id: g.id, name: String(g.attributes?.referenceName ?? '') },
      });
    }
  }
  return purchases;
}

export function purchaseLabel(p: Purchase): string {
  return `${p.kind === 'iap' ? 'In-app purchase' : 'Subscription'}: ${p.name} (${p.productId})`;
}

export async function gatherRelease(deps: Deps, profile: Profile, opts: { version?: string } = {}): Promise<ReleaseState> {
  const app = await findApp(deps, profile.bundleId);
  const builds = (await recentBuilds(deps, app.id, opts.version ? { version: opts.version } : {})).filter((b) => !b.expired);
  const versions = await listVersions(deps, app.id);
  const version = versions.find((v) => EDITABLE_STATES.includes(v.state));
  const liveVersion = versions.find((v) => LIVE.includes(v.state));
  const state: ReleaseState = {
    profile,
    app,
    builds,
    ...(builds[0] ? { build: builds[0] } : {}),
    versions,
    ...(version ? { version } : {}),
    ...(liveVersion ? { liveVersion } : {}),
    localizations: [],
    appInfoLocalizations: [],
    appInfoEditable: false,
    screenshots: {},
    purchases: [],
    groupVersions: [],
    price: 'unknown',
    availability: 'set',
  };

  if (version) {
    const attached = await orNone(
      callOperation(deps, 'app_store_versions_build_get_to_one_related', { pathParams: { id: version.id } }),
    );
    if (attached?.body?.data?.id) state.attachedBuildId = String(attached.body.data.id);
    state.localizations = (
      await listAll<Resource>(deps, 'app_store_versions_app_store_version_localizations_get_to_many_related', {
        pathParams: { id: version.id },
        query: { limit: 200 },
      })
    ).data;
    const reviewDetail = await getReviewDetail(deps, version.id);
    if (reviewDetail) state.reviewDetail = reviewDetail;
    const shown = state.localizations.find((l) => l.attributes?.locale === app.primaryLocale) ?? state.localizations[0];
    if (shown) {
      state.screenshotLocale = String(shown.attributes?.locale ?? '');
      const sets = await listAll<Resource>(deps, 'app_store_version_localizations_app_screenshot_sets_get_to_many_related', {
        pathParams: { id: shown.id },
        query: { limit: 50 },
      });
      for (const set of sets.data) {
        const shots = await listAll<Resource>(deps, 'app_screenshot_sets_app_screenshots_get_to_many_related', {
          pathParams: { id: set.id },
          query: { limit: 50 },
        });
        state.screenshots[String(set.attributes?.screenshotDisplayType ?? '')] = shots.data.length;
      }
    }
    if (profile.release === 'phased') {
      const phased = await orNone(
        callOperation(deps, 'app_store_versions_app_store_version_phased_release_get_to_one_related', { pathParams: { id: version.id } }),
      );
      if (phased?.body?.data) state.phasedRelease = phased.body.data;
    }
  }

  const info = await getAppInfo(deps, app.id);
  if (info) {
    state.appInfoEditable = appInfoEditable(info);
    state.appInfoLocalizations = (
      await listAll<Resource>(deps, 'app_infos_app_info_localizations_get_to_many_related', {
        pathParams: { id: info.id },
        query: { limit: 200 },
      })
    ).data;
    const ageRating = await getAgeRating(deps, info.id);
    if (ageRating) state.ageRating = ageRating;
  }
  state.purchases = await listPurchases(deps, app.id);
  const groups = new Map(readyPurchases(state).flatMap((p) => (p.group ? [[p.group.id, p.group] as const] : [])));
  state.groupVersions = await unsentGroupVersions(deps, [...groups.values()]);
  const gameCenter = await listGameCenter(deps, app.id);
  if (gameCenter) {
    state.gameCenter = gameCenter;
    if (version && readyGameCenter(gameCenter).length > 0) {
      const on = await gameCenterOnVersion(deps, version.id);
      if (on !== undefined) state.gameCenterOn = on;
    }
  }

  const price = await orNone(
    callOperation(deps, 'apps_app_price_schedule_get_to_one_related', { pathParams: { id: app.id }, query: { include: 'manualPrices' } }),
  );
  if (!price?.body?.data) state.price = 'missing';
  else {
    const linked = price.body.data.relationships?.manualPrices?.data;
    const included = price.body.included;
    if ((Array.isArray(linked) && linked.length > 0) || (Array.isArray(included) && included.length > 0)) state.price = 'set';
    else if (Array.isArray(linked) || Array.isArray(included)) state.price = 'missing';
  }
  const availability = await orNone(callOperation(deps, 'apps_app_availability_v2_get_to_one_related', { pathParams: { id: app.id } }));
  if (!availability?.body?.data) state.availability = 'missing';
  return state;
}

function conflictNeed(key: ConflictKey, label: string, appStoreConnect: unknown, profile: unknown, holdsSubmit = true): Need {
  return {
    what: `${label}: App Store Connect and the profile disagree`,
    how: `Call release_prepare (or ship) with adopt: ["${key}"] to take App Store Connect's value into the profile, or overwrite: ["${key}"] to replace it with the profile's.`,
    holdsSubmit,
    appStoreConnect,
    profile,
  };
}

function unconfirmedNeed(group: Group): Need {
  return {
    what: `The profile's "${GROUP_TITLES[group]}" facts are not confirmed`,
    how: 'Show them to the developer (profile_check lists them), then call profile_confirm.',
    holdsSubmit: true,
  };
}

function makePlan(deps: Deps, projectDir: string, s: ReleaseState, opts: ReleaseOptions): Plan {
  const plan: Plan = { fixes: [], needs: [], blocked: [], notes: [] };
  const { profile, app } = s;
  const config = loadConfig(deps);
  const store = loadState(deps);
  const overwrite = (k: ConflictKey) => opts.overwrite?.includes(k) === true;
  const adopt = (k: ConflictKey) => opts.adopt?.includes(k) === true;
  const confirmed = (g: Group) => isConfirmed(profile, g);
  const unconfirmed = new Set<Group>();
  const changeProfile = (change: (p: Profile) => Profile) => async () => {
    saveProfile(projectDir, change(loadProfile(projectDir)));
  };
  // These three feed the review notes and the App Privacy answers of every submission.
  for (const g of ['aiServices', 'services', 'signIn'] as const) if (!confirmed(g)) unconfirmed.add(g);

  // --- The build ---------------------------------------------------------
  const build = s.build;
  if (!build) {
    plan.blocked.push('There is no build yet. Upload one (build_upload, EAS or Xcode), then run this again.');
  } else if (build.state === 'PROCESSING') {
    plan.blocked.push(`Build ${build.buildNumber} (${build.version}) is still processing. Wait for it with build_status (waitMinutes), then run this again.`);
  } else if (build.state !== 'VALID') {
    plan.blocked.push(`Build ${build.buildNumber} (${build.version}) did not pass processing (${build.state}). Upload a fixed build.`);
  } else if (s.liveVersion && sameVersion(s.liveVersion.versionString, build.version)) {
    plan.blocked.push(`Version ${s.liveVersion.versionString} is already on the App Store. The next build needs a higher version number.`);
  }
  const inFlight = s.versions.find((v) => IN_REVIEW_STATES.includes(v.state));
  const pending = s.versions.find((v) => v.state === 'PENDING_DEVELOPER_RELEASE');
  const approved = s.versions.find((v) => APPROVED_NOT_LIVE.includes(v.state));
  if (inFlight) {
    plan.blocked.push(`Version ${inFlight.versionString} is already with App Review (${stateWords(inFlight.state)}). Follow it with release_status, or withdraw it with release_cancel.`);
  } else if (pending) {
    plan.blocked.push(`Version ${pending.versionString} is approved and waiting for you to release it. Release it with release_now.`);
  } else if (approved) {
    plan.blocked.push(`Version ${approved.versionString} is approved and on its way to the App Store (${stateWords(approved.state)}).`);
  }
  const buildUsable = build !== undefined && plan.blocked.length === 0;

  // --- Export compliance on the build -----------------------------------
  const answer = profile.encryption.usesNonExemptEncryption;
  if (buildUsable) {
    const words = (uses: boolean) => `${uses ? 'uses' : 'does not use'} non-exempt encryption`;
    const patch = (value: boolean) => async () => {
      await callOperation(deps, 'builds_update_instance', {
        pathParams: { id: build.id },
        body: { data: { type: 'builds', id: build.id, attributes: { usesNonExemptEncryption: value } } },
      });
    };
    if (build.usesNonExemptEncryption === undefined) {
      if (answer === null) {
        plan.needs.push({ what: 'The export compliance answer', how: 'Set encryption.usesNonExemptEncryption in appforge.json, then confirm it.', holdsSubmit: true });
      } else if (!confirmed('encryption')) {
        unconfirmed.add('encryption');
      } else {
        plan.fixes.push({ will: `Answer export compliance on build ${build.buildNumber}: ${words(answer)}`, did: `Answered export compliance on build ${build.buildNumber}: ${words(answer)}`, run: patch(answer) });
      }
    } else if (answer !== null && answer !== build.usesNonExemptEncryption) {
      const asc = build.usesNonExemptEncryption;
      if (adopt('encryption')) {
        plan.fixes.push({
          will: 'Take the export compliance answer from App Store Connect into the profile',
          did: 'Took the export compliance answer from App Store Connect into the profile',
          run: changeProfile((p) => ({ ...p, encryption: { ...p.encryption, usesNonExemptEncryption: asc } })),
        });
      } else if (overwrite('encryption') && confirmed('encryption')) {
        plan.fixes.push({ will: `Overwrite the export compliance answer on build ${build.buildNumber} with the profile's`, did: `Overwrote the export compliance answer on build ${build.buildNumber} with the profile's`, run: patch(answer) });
      } else {
        plan.needs.push(conflictNeed('encryption', 'Export compliance', words(asc), words(answer)));
      }
    }
  }

  // --- Age rating ---------------------------------------------------------
  const asc = s.ageRating?.attributes ?? {};
  const ascAnswer = (q: string) => (typeof asc[q] === 'string' || typeof asc[q] === 'boolean' ? (asc[q] as string | boolean) : undefined);
  const fillable = AGE_RATING_QUESTIONS.filter((q) => ascAnswer(q) === undefined && profile.ageRating[q] !== undefined);
  const differing = AGE_RATING_QUESTIONS.filter((q) => ascAnswer(q) !== undefined && profile.ageRating[q] !== undefined && ascAnswer(q) !== profile.ageRating[q]);
  const unknown = AGE_RATING_QUESTIONS.filter((q) => ascAnswer(q) === undefined && profile.ageRating[q] === undefined);
  // The answers of a live version cannot be changed. For an update they are written once the new
  // version exists (it brings its own editable copy), which the next round picks up.
  const patchAgeRating = (questions: string[]) =>
    s.appInfoEditable
      ? {
          run: async () => {
            if (!s.ageRating) throw new Error('App Store Connect returned no age rating record for this app.');
            await callOperation(deps, 'age_rating_declarations_update_instance', {
              pathParams: { id: s.ageRating.id },
              body: {
                data: {
                  type: 'ageRatingDeclarations',
                  id: s.ageRating.id,
                  attributes: Object.fromEntries(questions.map((q) => [q, profile.ageRating[q]])),
                },
              },
            });
          },
        }
      : {};
  if (differing.length > 0) {
    if (adopt('ageRating')) {
      const taken = Object.fromEntries(differing.map((q) => [q, ascAnswer(q)!]));
      plan.fixes.push({
        will: 'Take the age rating answers from App Store Connect into the profile',
        did: 'Took the age rating answers from App Store Connect into the profile',
        run: changeProfile((p) => ({ ...p, ageRating: { ...p.ageRating, ...taken } })),
      });
    } else if (overwrite('ageRating') && confirmed('ageRating')) {
      plan.fixes.push({
        will: "Overwrite the age rating answers in App Store Connect with the profile's",
        did: "Overwrote the age rating answers in App Store Connect with the profile's",
        ...patchAgeRating([...differing, ...fillable]),
      });
    } else {
      if (overwrite('ageRating')) unconfirmed.add('ageRating');
      plan.needs.push(
        conflictNeed('ageRating', 'Age rating', Object.fromEntries(differing.map((q) => [q, ascAnswer(q)])), Object.fromEntries(differing.map((q) => [q, profile.ageRating[q]]))),
      );
    }
  } else if (fillable.length > 0) {
    if (!confirmed('ageRating')) unconfirmed.add('ageRating');
    else {
      plan.fixes.push({ will: `Fill in the missing age rating answers (${fillable.length})`, did: `Filled in the missing age rating answers (${fillable.length})`, ...patchAgeRating(fillable) });
    }
  }
  if (unknown.length > 0) {
    plan.needs.push({ what: `Age rating answers (${unknown.length} missing)`, how: 'Add them under ageRating in appforge.json, then confirm them.', holdsSubmit: true, questions: unknown });
  }

  // --- Content rights -----------------------------------------------------
  const setContentRights = (value: string) => async () => {
    await callOperation(deps, 'apps_update_instance', {
      pathParams: { id: app.id },
      body: { data: { type: 'apps', id: app.id, attributes: { contentRightsDeclaration: value } } },
    });
  };
  if (!app.contentRights) {
    if (profile.contentRights) {
      plan.fixes.push({ will: 'Set the content rights answer', did: 'Set the content rights answer', run: setContentRights(profile.contentRights) });
    } else {
      plan.needs.push({ what: 'Whether the app uses third-party content', how: 'Set contentRights in appforge.json to DOES_NOT_USE_THIRD_PARTY_CONTENT or USES_THIRD_PARTY_CONTENT.', holdsSubmit: true });
    }
  } else if (profile.contentRights && profile.contentRights !== app.contentRights) {
    const value = app.contentRights as NonNullable<Profile['contentRights']>;
    if (adopt('contentRights')) {
      plan.fixes.push({ will: 'Take the content rights answer from App Store Connect into the profile', did: 'Took the content rights answer from App Store Connect into the profile', run: changeProfile((p) => ({ ...p, contentRights: value })) });
    } else if (overwrite('contentRights')) {
      plan.fixes.push({ will: "Overwrite the content rights answer in App Store Connect with the profile's", did: "Overwrote the content rights answer in App Store Connect with the profile's", run: setContentRights(profile.contentRights) });
    } else {
      plan.needs.push(conflictNeed('contentRights', 'Content rights', app.contentRights, profile.contentRights));
    }
  }

  // --- The version ---------------------------------------------------------
  let version = s.version;
  let versionWillExist = version !== undefined;
  if (buildUsable) {
    if (!version) {
      versionWillExist = true;
      plan.fixes.push({
        will: `Create version ${build.version} (${releaseWords(profile)})`,
        did: `Created version ${build.version} (${releaseWords(profile)})`,
        run: async () => {
          await callOperation(deps, 'app_store_versions_create_instance', {
            body: {
              data: {
                type: 'appStoreVersions',
                attributes: { platform: 'IOS', versionString: build.version, releaseType: releaseTypeFor(profile) },
                relationships: { app: { data: { type: 'apps', id: app.id } } },
              },
            },
          });
        },
      });
      plan.notes.push(`Version ${build.version} does not exist yet, so its listing text and screenshots are checked once release_prepare or ship has created it.`);
    } else if (!sameVersion(version.versionString, build.version)) {
      const open = version;
      if (opts.renameVersion) {
        plan.fixes.push({
          will: `Rename version ${open.versionString} to ${build.version}`,
          did: `Renamed version ${open.versionString} to ${build.version}`,
          run: async () => {
            await callOperation(deps, 'app_store_versions_update_instance', {
              pathParams: { id: open.id },
              body: { data: { type: 'appStoreVersions', id: open.id, attributes: { versionString: build.version } } },
            });
          },
        });
      } else {
        plan.needs.push({
          what: `App Store Connect has version ${open.versionString} open, but the newest build is ${build.version} (${build.buildNumber})`,
          how: `Upload a build for ${open.versionString}, or call again with renameVersion: true to rename the open version to ${build.version}.`,
          holdsSubmit: true,
        });
        version = undefined;
        versionWillExist = false;
      }
    }
  }
  const versionReady = version !== undefined && buildUsable && sameVersion(version.versionString, build.version);
  // Apple's name for the version when it already exists under an equal number (1.3 for a 1.3.0 build).
  const versionName = version && build && versionReady ? version.versionString : (build?.version ?? '');

  // --- Build attached -------------------------------------------------------
  if (buildUsable && versionWillExist && s.attachedBuildId !== build.id) {
    const target = version;
    const replaced = s.builds.find((b) => b.id === s.attachedBuildId);
    const tail = replaced ? `, replacing build ${replaced.buildNumber}` : '';
    plan.fixes.push({
      will: `Attach build ${build.buildNumber} to version ${versionName}${tail}`,
      did: `Attached build ${build.buildNumber} to version ${versionName}${tail}`,
      ...(target && versionReady
        ? {
            run: async () => {
              await callOperation(deps, 'app_store_versions_build_update_to_one_relationship', {
                pathParams: { id: target.id },
                body: { data: { type: 'builds', id: build.id } },
              });
            },
          }
        : {}),
    });
  }

  // --- Release type -----------------------------------------------------------
  if (version && version.releaseType && version.releaseType !== 'SCHEDULED' && version.releaseType !== releaseTypeFor(profile)) {
    const open = version;
    const ascType = open.releaseType === 'MANUAL' ? 'manual' : 'automatic';
    if (adopt('releaseType')) {
      plan.fixes.push({ will: 'Take the release setting from App Store Connect into the profile', did: 'Took the release setting from App Store Connect into the profile', run: changeProfile((p) => ({ ...p, release: ascType })) });
    } else if (overwrite('releaseType')) {
      plan.fixes.push({
        will: `Set version ${open.versionString} to be ${releaseWords(profile)}`,
        did: `Set version ${open.versionString} to be ${releaseWords(profile)}`,
        run: async () => {
          await callOperation(deps, 'app_store_versions_update_instance', {
            pathParams: { id: open.id },
            body: { data: { type: 'appStoreVersions', id: open.id, attributes: { releaseType: releaseTypeFor(profile) } } },
          });
        },
      });
    } else {
      plan.needs.push(conflictNeed('releaseType', 'Release after approval', ascType, profile.release, false));
    }
  }

  // --- App Review information ---------------------------------------------------
  if (versionWillExist) {
    const detail = s.reviewDetail?.attributes ?? {};
    const attributes: Record<string, unknown> = {};
    const parts: string[] = [];
    let refreshOnly = true;

    const contact = getContact(config);
    if (!has(detail.contactEmail)) {
      if (contact) {
        Object.assign(attributes, { contactFirstName: contact.firstName, contactLastName: contact.lastName, contactPhone: contact.phone, contactEmail: contact.email });
        parts.push('contact');
        refreshOnly = false;
      } else {
        plan.needs.push({ what: 'The review contact (name, phone, email)', how: 'Run contact_set once; it is kept outside the project.', holdsSubmit: true });
      }
    }

    const required = profile.signIn.required;
    if (required === null) {
      plan.needs.push({ what: 'Whether reviewers need to sign in', how: 'Set signIn.required in appforge.json, then confirm it.', holdsSubmit: true });
    } else if (confirmed('signIn')) {
      const ascRequired = detail.demoAccountRequired === true;
      const ascName = has(detail.demoAccountName) ? detail.demoAccountName : undefined;
      const password = getDemoPassword(config, profile.bundleId);
      const differs = ascRequired && (!required || (ascName !== undefined && ascName !== profile.signIn.demoUsername));
      const writeSignIn = () => {
        attributes.demoAccountRequired = required;
        if (required) {
          attributes.demoAccountName = profile.signIn.demoUsername;
          if (password) attributes.demoAccountPassword = password;
        }
        parts.push('sign-in details');
      };
      if (required && !profile.signIn.demoUsername) {
        plan.needs.push({ what: 'The demo account username', how: 'Set signIn.demoUsername in appforge.json, then confirm it.', holdsSubmit: true });
      } else if (differs) {
        if (adopt('signIn')) {
          plan.fixes.push({
            will: 'Take the sign-in details from App Store Connect into the profile',
            did: 'Took the sign-in details from App Store Connect into the profile',
            run: changeProfile((p) => ({ ...p, signIn: { ...p.signIn, required: true, ...(ascName ? { demoUsername: ascName } : {}) } })),
          });
        } else if (overwrite('signIn')) {
          writeSignIn();
          refreshOnly = false;
        } else {
          plan.needs.push(
            conflictNeed('signIn', 'Sign-in', { required: ascRequired, demoUsername: ascName }, { required, demoUsername: profile.signIn.demoUsername }),
          );
        }
      } else if (required) {
        const ascHasPassword = has(detail.demoAccountPassword);
        if (!password && !ascHasPassword) {
          plan.needs.push({
            what: 'The demo account password',
            how: `Type it by hand into ${configPath(deps)} as "demoPasswords": { "${profile.bundleId}": "..." }. No tool accepts it, so it never passes through a conversation.`,
            holdsSubmit: true,
          });
        }
        const passwordMark = password ? fingerprint([s.version?.id ?? '', password]) : undefined;
        const passwordStale = password !== undefined && (ascHasPassword ? detail.demoAccountPassword !== password : store.demoPasswordSent !== passwordMark);
        if (!ascRequired || ascName !== profile.signIn.demoUsername || passwordStale) {
          writeSignIn();
          refreshOnly = false;
        }
      } else if (s.reviewDetail === undefined || detail.demoAccountRequired === undefined || detail.demoAccountRequired === null) {
        writeSignIn();
        refreshOnly = false;
      }
    }

    // Review notes.
    const notesMissing: Need[] = [];
    if (!has(profile.customReviewNotes)) {
      if (!profile.about.summary.trim()) notesMissing.push({ what: 'What the app does, in two or three sentences', how: 'Write it under about.summary in appforge.json. It opens the review notes.', holdsSubmit: true });
      if (profile.about.features.length === 0) notesMissing.push({ what: 'How a reviewer reaches each main feature', how: 'List them under about.features in appforge.json as { "name": ..., "how": ... }.', holdsSubmit: true });
      for (const ai of profile.aiServices) {
        if (!ai.dataSent.trim()) notesMissing.push({ what: `What data ${ai.name} receives`, how: 'Fill in dataSent for it under aiServices in appforge.json. App Review asks about every AI service.', holdsSubmit: true });
      }
    }
    const wanted = expectedReviewNotes(profile);
    const current = has(detail.notes) ? detail.notes : '';
    const ours = current !== '' && (store.notesWritten as Record<string, string> | undefined)?.[profile.bundleId] === fingerprint(current);
    if (current !== wanted) {
      const check = checkText(wanted, 'review-notes');
      const unmentioned = aiServicesNotMentioned(profile, wanted);
      if (current !== '' && !ours && adopt('reviewNotes')) {
        plan.fixes.push({
          will: 'Take the review notes from App Store Connect into the profile',
          did: 'Took the review notes from App Store Connect into the profile',
          run: changeProfile((p) => ({ ...p, customReviewNotes: current })),
        });
      } else if (current !== '' && !ours && !overwrite('reviewNotes')) {
        plan.needs.push(conflictNeed('reviewNotes', 'Review notes', current, wanted));
      } else if (notesMissing.length > 0) {
        plan.needs.push(...notesMissing);
      } else if (!check.ok) {
        plan.blocked.push(`The review notes are ${n(check.length)} characters; the limit is ${n(check.limit)}. Shorten about.features or reviewNotes in appforge.json.`);
      } else if (unmentioned.length > 0) {
        for (const name of unmentioned) {
          plan.needs.push({ what: `The review notes do not mention ${name}`, how: 'App Review asks about every AI service. Add it to customReviewNotes in appforge.json, or remove customReviewNotes to use the standard notes.', holdsSubmit: true });
        }
      } else if (confirmed('aiServices') && confirmed('services') && confirmed('signIn') && profile.signIn.required !== null) {
        // The notes state these facts to App Review, so they wait until the developer has confirmed every one.
        attributes.notes = wanted;
        parts.push('review notes');
        if (current === '') refreshOnly = false;
      }
    } else {
      const unmentioned = aiServicesNotMentioned(profile, current);
      for (const name of unmentioned) {
        plan.needs.push({ what: `The review notes do not mention ${name}`, how: 'App Review asks about every AI service. Add it to the notes (review_notes_set), or overwrite them with the standard notes: overwrite: ["reviewNotes"].', holdsSubmit: true });
      }
    }

    if (parts.length > 0) {
      const target = version;
      const existing = s.reviewDetail;
      const verb = existing && refreshOnly ? ['Update', 'Updated'] : ['Fill in', 'Filled in'];
      plan.fixes.push({
        will: `${verb[0]} App Review information: ${parts.join(', ')}`,
        did: `${verb[1]} App Review information: ${parts.join(', ')}`,
        ...(target && versionReady
          ? {
              run: async () => {
                if (existing) {
                  await callOperation(deps, 'app_store_review_details_update_instance', {
                    pathParams: { id: existing.id },
                    body: { data: { type: 'appStoreReviewDetails', id: existing.id, attributes } },
                  });
                } else {
                  await callOperation(deps, 'app_store_review_details_create_instance', {
                    body: {
                      data: {
                        type: 'appStoreReviewDetails',
                        attributes,
                        relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: target.id } } },
                      },
                    },
                  });
                }
                const after = loadState(deps);
                const password = getDemoPassword(loadConfig(deps), profile.bundleId);
                saveState(deps, {
                  ...after,
                  ...(typeof attributes.notes === 'string'
                    ? { notesWritten: { ...(after.notesWritten as Record<string, string> | undefined), [profile.bundleId]: fingerprint(attributes.notes) } }
                    : {}),
                  ...(attributes.demoAccountPassword && password ? { demoPasswordSent: fingerprint([target.id, password]) } : {}),
                });
              },
            }
          : {}),
      });
    }
  }

  // --- Phased release ---------------------------------------------------------------
  if (profile.release === 'phased' && s.liveVersion && versionWillExist && !s.phasedRelease) {
    const target = version;
    plan.fixes.push({
      will: `Set up a phased release for version ${build?.version ?? target?.versionString ?? ''}`,
      did: `Set up a phased release for version ${build?.version ?? target?.versionString ?? ''}`,
      ...(target && versionReady
        ? {
            run: async () => {
              await callOperation(deps, 'app_store_version_phased_releases_create_instance', {
                body: {
                  data: {
                    type: 'appStoreVersionPhasedReleases',
                    attributes: { phasedReleaseState: 'INACTIVE' },
                    relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: target.id } } },
                  },
                },
              });
            },
          }
        : {}),
    });
  }

  // --- Listing text and screenshots ---------------------------------------------------
  if (version && versionReady) {
    const over = (locale: string, label: string, value: unknown, limit: number) => {
      if (typeof value === 'string' && value.length > limit) {
        plan.blocked.push(`${locale}: the ${label} ${label.endsWith('s') ? 'are' : 'is'} ${n(value.length)} characters; the limit is ${n(limit)}.`);
        return true;
      }
      return false;
    };
    for (const loc of s.localizations) {
      const a = loc.attributes ?? {};
      const locale = String(a.locale ?? '');
      if (!has(a.description)) plan.blocked.push(`${locale}: the description is missing. Write it and set it with listing_set.`);
      else over(locale, 'description', a.description, FIELD_LIMITS.description);
      if (!has(a.keywords)) plan.blocked.push(`${locale}: the keywords are missing. Write them and set them with listing_set.`);
      else over(locale, 'keywords', a.keywords, FIELD_LIMITS.keywords);
      if (!has(a.supportUrl)) plan.blocked.push(`${locale}: the support URL is missing. Set it with listing_set.`);
      if (s.liveVersion && !has(a.whatsNew)) plan.blocked.push(`${locale}: the "What's New" text is missing. Write it and set it with listing_set.`);
      else over(locale, '"What\'s New" text', a.whatsNew, FIELD_LIMITS['whats-new']);
      over(locale, 'promotional text', a.promotionalText, FIELD_LIMITS['promotional-text']);
    }
    for (const loc of s.appInfoLocalizations) {
      const a = loc.attributes ?? {};
      const locale = String(a.locale ?? '');
      over(locale, 'name', a.name, FIELD_LIMITS.name);
      over(locale, 'subtitle', a.subtitle, FIELD_LIMITS.subtitle);
      if (!has(a.privacyPolicyUrl)) plan.blocked.push(`${locale}: the privacy policy URL is missing. Set it with listing_set.`);
    }
    const count = (slots: string[]) => slots.reduce((sum, slot) => sum + (s.screenshots[slot] ?? 0), 0);
    const iphone = count(['APP_IPHONE_67', 'APP_IPHONE_65']);
    const ipad = count(['APP_IPAD_PRO_3GEN_129', 'APP_IPAD_PRO_129']);
    if (iphone === 0 && ipad === 0) {
      plan.blocked.push(`There are no iPhone screenshots (6.9-inch or 6.5-inch) for ${s.screenshotLocale ?? app.primaryLocale}. Upload them with screenshots_upload.`);
    } else if (ipad === 0) {
      plan.notes.push('There are no 13-inch iPad screenshots. Apple needs them only if the app runs on iPad.');
    }
  }

  // --- Price, availability, purchases ---------------------------------------------------
  if (s.price === 'missing') {
    plan.blocked.push('The app has no price set (free is a price too). Set it in App Store Connect under Pricing and Availability.');
  } else if (s.price === 'unknown') {
    plan.notes.push('I could not tell whether a price is set. Check Pricing and Availability in App Store Connect.');
  }
  if (s.availability === 'missing') {
    plan.blocked.push('The app has no countries or regions selected. Set them in App Store Connect under Pricing and Availability.');
  }
  for (const p of s.purchases) {
    if (p.state === 'MISSING_METADATA') {
      plan.needs.push({
        what: `${p.kind === 'iap' ? 'In-app purchase' : 'Subscription'} ${p.name} (${p.productId}) is missing metadata and will not be submitted`,
        how: 'Finish it in App Store Connect if it should ship with this version.',
        holdsSubmit: false,
      });
    }
  }

  const gameCenter = readyGameCenter(s.gameCenter);
  if (gameCenter.length > 0) {
    const count = `${gameCenter.length} Game Center item${gameCenter.length === 1 ? ' is' : 's are'}`;
    if (s.version && s.gameCenterOn !== true) {
      plan.needs.push({
        what: `Game Center is switched off for version ${s.version.versionString}, and ${count} waiting to be submitted`,
        how: 'If this build uses them, switch Game Center on for the version in App Store Connect (on the version page, under Game Center). If it does not, submit with skipGameCenter: true.',
        holdsSubmit: false,
      });
    }
    plan.notes.push(`Game Center items that go to App Review with this version (${gameCenter.length}): ${gameCenter.map((i) => i.label).join('; ')}.`);
  }

  // --- App Privacy ---------------------------------------------------------------------
  const hash = privacyHash(profile);
  if (store.privacy?.[profile.bundleId] !== hash) {
    const sheetTrusted = confirmed('aiServices') && confirmed('services');
    if (opts.privacyUpdated && sheetTrusted) {
      if (opts.apply) saveState(deps, { ...store, privacy: { ...store.privacy, [profile.bundleId]: hash } });
    } else if (sheetTrusted) {
      plan.needs.push({
        what: 'App Privacy answers need entering by hand in App Store Connect',
        how: "Apple's API cannot set them. Enter the answers from the sheet under App Privacy, then call ship again with privacyUpdated: true. This comes up only when the app's data collection changes.",
        holdsSubmit: true,
        sheet: buildPrivacySheet(profile).text,
      });
    }
  }

  plan.needs.unshift(...[...unconfirmed].map(unconfirmedNeed));
  return plan;
}

/** An error for a step that failed partway through a run, keeping the list of what had already been done. */
export function stoppedAt(step: string, err: unknown, done: string[]): Error {
  const why = err instanceof Error ? err.message : String(err);
  return new Error(`Stopped at "${step}": ${why}${done.length ? ` Already done: ${done.join('; ')}.` : ' Nothing had been changed before that.'}`);
}

/** Reads the app's state and, with apply, makes every draft-level fill the profile allows. */
export async function runRelease(deps: Deps, projectDir: string, opts: ReleaseOptions): Promise<ReleaseReport> {
  const done: string[] = [];
  let state!: ReleaseState;
  let plan!: Plan;
  for (let round = 0; round < 4; round++) {
    state = await gatherRelease(deps, loadProfile(projectDir), opts.version ? { version: opts.version } : {});
    plan = makePlan(deps, projectDir, state, opts);
    const runnable = plan.fixes.filter((f) => f.run);
    if (!opts.apply || runnable.length === 0) break;
    for (const fix of runnable) {
      try {
        await fix.run!();
      } catch (err) {
        throw stoppedAt(fix.will, err, done);
      }
      done.push(fix.did);
    }
  }
  const wouldDo = plan.fixes.map((f) => f.will);
  return {
    state,
    done,
    wouldDo,
    needsYou: plan.needs,
    blocked: plan.blocked,
    notes: plan.notes,
    ready: plan.blocked.length === 0 && wouldDo.length === 0 && !plan.needs.some((need) => need.holdsSubmit),
  };
}

export function readyPurchases(state: ReleaseState): Purchase[] {
  return state.purchases.filter((p) => p.state === 'READY_TO_SUBMIT');
}

export interface SubmitOptions {
  skipPurchases?: boolean;
  skipGameCenter?: boolean;
}

/** What goes to App Review beside the version, and what is being held back, by label. */
export function alongside(state: ReleaseState, opts: SubmitOptions = {}): { sent: string[]; heldBack: string[] } {
  const purchases = [...readyPurchases(state).map(purchaseLabel), ...state.groupVersions.map((g) => g.label)];
  const gameCenter = readyGameCenter(state.gameCenter).map((i) => i.label);
  return {
    sent: [...(opts.skipPurchases ? [] : purchases), ...(opts.skipGameCenter ? [] : gameCenter)],
    heldBack: [...(opts.skipPurchases ? purchases : []), ...(opts.skipGameCenter ? gameCenter : [])],
  };
}

/** What a submission will do, in plain data, for the confirm preview. */
export function submitPreview(report: ReleaseReport, opts: SubmitOptions = {}): Record<string, unknown> {
  const { state } = report;
  const version = state.version!;
  const build = state.build!;
  const detail = state.reviewDetail?.attributes ?? {};
  let afterApproval = 'You release it by hand (release_now).';
  if (version.releaseType === 'AFTER_APPROVAL') {
    afterApproval = `It goes live automatically as soon as it is approved.${state.phasedRelease ? ' Phased over 7 days.' : ''}`;
  } else if (version.releaseType === 'SCHEDULED') {
    afterApproval = `It goes live automatically on ${String(version.raw.attributes?.earliestReleaseDate ?? 'the scheduled date')}, if approved by then.`;
  }
  const { sent, heldBack } = alongside(state, opts);
  return {
    submits: `${state.app.name} ${version.versionString} (build ${build.buildNumber}) to App Review`,
    afterApproval,
    alsoSubmits: sent,
    ...(opts.skipPurchases || opts.skipGameCenter ? { notSubmitted: heldBack } : {}),
    exportCompliance: `${build.usesNonExemptEncryption ? 'uses' : 'does not use'} non-exempt encryption`,
    signIn: detail.demoAccountRequired ? `Demo account ${String(detail.demoAccountName ?? '')}` : 'No sign-in needed',
    reviewContact: String(detail.contactEmail ?? ''),
    reviewNotes: String(detail.notes ?? ''),
  };
}

/** Why a report is not ready, as lines for an error message. */
export function notReadyLines(report: ReleaseReport): string[] {
  return [
    ...report.blocked,
    ...report.needsYou.filter((need) => need.holdsSubmit).map((need) => `${need.what}. ${need.how}`),
    ...(report.wouldDo.length > 0 ? [`release_prepare has not been run yet. It would: ${report.wouldDo.join('; ')}.`] : []),
  ];
}
