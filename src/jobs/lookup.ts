/** Finding apps, versions and builds from the short references people type. */
import { callOperation, listAll } from '../api/op.js';
import type { Deps } from '../core/deps.js';
import { AscHttpError } from '../core/errors.js';

/** A JSON:API resource as App Store Connect returns it. */
export interface Resource<A = Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  type: string;
  id: string;
  attributes?: A;
  relationships?: Record<string, { data?: { type: string; id: string } | { type: string; id: string }[] | null }>;
}

export interface AppRef {
  id: string;
  name: string;
  bundleId: string;
  primaryLocale: string;
  /** Apple's content rights answer, when it has one. */
  contentRights?: string;
}

export interface VersionRef {
  id: string;
  versionString: string;
  state: string;
  platform: string;
  releaseType?: string;
  raw: Resource;
}

export type Platform = 'IOS' | 'MAC_OS' | 'TV_OS' | 'VISION_OS';

/** States in which a version's listing can still be edited. */
export const EDITABLE_STATES = [
  'PREPARE_FOR_SUBMISSION',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
  'READY_FOR_REVIEW',
];
/** States in which a version is with Apple or about to be. */
export const IN_REVIEW_STATES = ['WAITING_FOR_REVIEW', 'IN_REVIEW'];
export const LIVE_STATES = ['READY_FOR_DISTRIBUTION'];
/** States a version only reaches once App Review has approved it. */
export const APPROVED_STATES = [
  'PENDING_DEVELOPER_RELEASE',
  'PENDING_APPLE_RELEASE',
  'PROCESSING_FOR_DISTRIBUTION',
  'READY_FOR_DISTRIBUTION',
  'REPLACED_WITH_NEW_VERSION',
];

function toApp(r: Resource): AppRef {
  return {
    id: r.id,
    name: String(r.attributes?.name ?? ''),
    bundleId: String(r.attributes?.bundleId ?? ''),
    primaryLocale: String(r.attributes?.primaryLocale ?? 'en-US'),
    ...(r.attributes?.contentRightsDeclaration ? { contentRights: String(r.attributes.contentRightsDeclaration) } : {}),
  };
}

/** ref is a numeric app ID, a bundle ID, or the app's name. */
export async function findApp(deps: Deps, ref: string): Promise<AppRef> {
  const wanted = ref.trim();
  if (/^\d+$/.test(wanted)) {
    const { body } = await callOperation(deps, 'apps_get_instance', { pathParams: { id: wanted } });
    return toApp(body.data);
  }
  const byBundle = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(wanted);
  const { body } = await callOperation(deps, 'apps_get_collection', {
    query: { [byBundle ? 'filter[bundleId]' : 'filter[name]']: wanted, limit: 50 },
  });
  const found: AppRef[] = (body.data ?? []).map(toApp);
  const exact = found.filter((a) => (byBundle ? a.bundleId === wanted : a.name === wanted));
  const matches = exact.length > 0 ? exact : found;
  if (matches.length === 0) {
    throw new Error(`No app matches "${wanted}". apps_list shows the apps this key can see.`);
  }
  if (matches.length > 1) {
    throw new Error(
      `More than one app matches "${wanted}": ${matches.map((a) => a.bundleId).join(', ')}. Use the bundle ID.`,
    );
  }
  return matches[0]!;
}

function toVersion(r: Resource): VersionRef {
  return {
    id: r.id,
    versionString: String(r.attributes?.versionString ?? ''),
    state: String(r.attributes?.appVersionState ?? r.attributes?.appStoreState ?? ''),
    platform: String(r.attributes?.platform ?? ''),
    ...(r.attributes?.releaseType ? { releaseType: String(r.attributes.releaseType) } : {}),
    raw: r,
  };
}

export async function listVersions(deps: Deps, appId: string, platform: Platform = 'IOS'): Promise<VersionRef[]> {
  const { data } = await listAll<Resource>(deps, 'apps_app_store_versions_get_to_many_related', {
    pathParams: { id: appId },
    query: { 'filter[platform]': platform, limit: 50 },
  }, 2);
  return data.map(toVersion);
}

/** The version open for editing, or the one with the given version string. */
/** "1.0.0" to "1": numbers without leading zeros, trailing zero parts dropped. */
function versionKey(version: string): string {
  const parts = version.trim().split('.').map((part) => (/^\d+$/.test(part) ? String(Number(part)) : part));
  while (parts.length > 1 && parts.at(-1) === '0') parts.pop();
  return parts.join('.');
}

/** Apple treats 1.0 and 1.0.0 as one version: a build numbered 1.0.0 goes with App Store version 1.0. */
export function sameVersion(a: string, b: string): boolean {
  return a.trim() !== '' && b.trim() !== '' && versionKey(a) === versionKey(b);
}

/** The ways one version may be written, for filters that match text exactly. */
export function versionForms(version: string): string[] {
  const key = versionKey(version);
  const forms = [version.trim(), key];
  for (let padded = key; padded.split('.').length < 3; ) {
    padded = `${padded}.0`;
    forms.push(padded);
  }
  return [...new Set(forms)];
}

export async function findVersion(
  deps: Deps,
  appId: string,
  want: { editable?: boolean; versionString?: string; platform?: Platform },
): Promise<VersionRef | undefined> {
  const versions = await listVersions(deps, appId, want.platform ?? 'IOS');
  if (want.versionString) return versions.find((v) => sameVersion(v.versionString, want.versionString!));
  if (want.editable) return versions.find((v) => EDITABLE_STATES.includes(v.state));
  return versions[0];
}

export function relatedId(r: Resource, relationship: string): string | undefined {
  const data = r.relationships?.[relationship]?.data;
  return data && !Array.isArray(data) ? data.id : undefined;
}

/** Runs a lookup that may find nothing; a 404 becomes undefined. */
export async function orNone<T>(lookup: Promise<T>): Promise<T | undefined> {
  try {
    return await lookup;
  } catch (err) {
    if (err instanceof AscHttpError && err.status === 404) return undefined;
    throw err;
  }
}

/** The app info record that can still be edited, or the only one. */
export async function getAppInfo(deps: Deps, appId: string): Promise<Resource | undefined> {
  const { body } = await callOperation(deps, 'apps_app_infos_get_to_many_related', {
    pathParams: { id: appId },
    query: { limit: 10 },
  });
  const infos: Resource[] = body.data ?? [];
  return infos.find(appInfoEditable) ?? infos[0];
}

/** False for the app info of a version that is live or with App Review: Apple refuses changes to it. */
export function appInfoEditable(info: Resource): boolean {
  const state = String(info.attributes?.state ?? info.attributes?.appStoreState ?? '');
  return !['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_RELEASE', 'ACCEPTED', 'REPLACED_WITH_NEW_INFO'].includes(state);
}

export async function getAgeRating(deps: Deps, appInfoId: string): Promise<Resource | undefined> {
  const found = await orNone(
    callOperation(deps, 'app_infos_age_rating_declaration_get_to_one_related', { pathParams: { id: appInfoId } }),
  );
  return found?.body?.data ?? undefined;
}

export async function getReviewDetail(deps: Deps, versionId: string): Promise<Resource | undefined> {
  const found = await orNone(
    callOperation(deps, 'app_store_versions_app_store_review_detail_get_to_one_related', { pathParams: { id: versionId } }),
  );
  return found?.body?.data ?? undefined;
}

export interface BuildInfo {
  id: string;
  /** The build number, such as 42. */
  buildNumber: string;
  /** The marketing version it was built for, such as 1.2. */
  version: string;
  state: string;
  expired: boolean;
  uploaded: string;
  /** Apple's export compliance flag; undefined when not answered. */
  usesNonExemptEncryption?: boolean;
}

/** An app's builds, newest first. */
export async function recentBuilds(
  deps: Deps,
  appId: string,
  opts: { limit?: number; version?: string } = {},
): Promise<BuildInfo[]> {
  const { body } = await callOperation(deps, 'builds_get_collection', {
    query: {
      'filter[app]': appId,
      // Named in full so that a build still processing is listed too, whatever Apple's default is.
      'filter[processingState]': 'PROCESSING,FAILED,INVALID,VALID',
      ...(opts.version ? { 'filter[preReleaseVersion.version]': versionForms(opts.version).join(',') } : {}),
      sort: '-uploadedDate',
      limit: opts.limit ?? 10,
      include: 'preReleaseVersion',
    },
  });
  const included: Resource[] = body.included ?? [];
  return ((body.data ?? []) as Resource[]).map((b) => {
    const pre = included.find((i) => i.type === 'preReleaseVersions' && i.id === relatedId(b, 'preReleaseVersion'));
    const flag = b.attributes?.usesNonExemptEncryption;
    return {
      id: b.id,
      buildNumber: String(b.attributes?.version ?? ''),
      version: String(pre?.attributes?.version ?? ''),
      state: String(b.attributes?.processingState ?? ''),
      expired: b.attributes?.expired === true,
      uploaded: String(b.attributes?.uploadedDate ?? ''),
      ...(typeof flag === 'boolean' ? { usesNonExemptEncryption: flag } : {}),
    };
  });
}

/** Where a build stands for outside testers (beta review), or undefined when Apple has no record yet. */
export async function betaStateOf(deps: Deps, buildId: string): Promise<string | undefined> {
  const detail = await orNone(callOperation(deps, 'builds_build_beta_detail_get_to_one_related', { pathParams: { id: buildId } }));
  const state = detail?.body?.data?.attributes?.externalBuildState;
  return typeof state === 'string' ? state : undefined;
}

/** "WAITING_FOR_REVIEW" to "waiting for review". */
export const stateWords = (state: string): string => state.toLowerCase().replace(/_/g, ' ');
