/**
 * A small in-memory App Store Connect with one app, for tests that follow a
 * whole job. Writes change the state, so later reads see them. Every request
 * is still checked against Apple's spec by specFake.
 */
import { FULL_AGE_RATING } from './profile.js';
import { res, specFake, type SpecFake, type SpecHandler } from './spec-fake.js';

type R = ReturnType<typeof res>;
const notFound = { status: 404, body: { errors: [{ status: '404', code: 'NOT_FOUND', title: 'Not found', detail: 'There is no resource here.' }] } };

export interface World {
  app: R;
  builds: R[];
  preReleaseVersions: R[];
  versions: R[];
  versionBuild: Record<string, string | null>;
  localizations: Record<string, R[]>;
  appInfo: R;
  appInfoLocalizations: R[];
  ageRating: R;
  reviewDetails: Record<string, R>;
  /** Attachments of the App Review information, by review detail id. */
  reviewAttachments: Record<string, R[]>;
  screenshotSets: Record<string, R[]>;
  screenshots: Record<string, R[]>;
  iaps: R[];
  subscriptionGroups: R[];
  subscriptions: Record<string, R[]>;
  /** Subscription group versions, by group. */
  groupVersions: Record<string, R[]>;
  /** Null for an app that does not use Game Center. `versions` holds the version records of every item. */
  gameCenter: { leaderboards: R[]; achievements: R[]; leaderboardSets: R[]; activities: R[]; challenges: R[]; versions: R[] } | null;
  /** Whether Game Center is switched on for the app's versions; null when it was never set up on them. */
  gameCenterOn: boolean | null;
  customPages: R[];
  customPageVersions: Record<string, R[]>;
  experiments: R[];
  hasPrice: boolean;
  hasAvailability: boolean;
  reviewSubmissions: R[];
  submissionItems: Record<string, R[]>;
  phasedReleases: Record<string, R>;
  releaseRequests: string[];
  betaGroups: R[];
  groupBuilds: Record<string, string[]>;
  groupTesters: Record<string, R[]>;
  betaAppLocalizations: R[];
  betaBuildLocalizations: Record<string, R[]>;
  betaReviewDetail: R;
  betaSubmissions: Record<string, R>;
  betaDetails: Record<string, R>;
  testers: R[];
  customerReviews: R[];
  reviewResponses: Record<string, R>;
  nextId: number;
}

const build = (id: string, number: string, pre: string, attrs: Record<string, unknown> = {}) =>
  res('builds', id, { version: number, processingState: 'VALID', expired: false, uploadedDate: `2026-12-0${number === '42' ? 2 : 1}T10:00:00Z`, ...attrs },
    { preReleaseVersion: { data: { type: 'preReleaseVersions', id: pre } } });

/** An update ready to go: 1.1 is on the App Store, build 42 of 1.2 has been processed, nothing else done. */
export function defaultWorld(): World {
  return {
    app: res('apps', '123', { name: 'Lettra', bundleId: 'com.example.lettra', primaryLocale: 'en-GB', sku: 'L1', contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' }),
    builds: [build('b42', '42', 'p12'), build('b41', '41', 'p11', { usesNonExemptEncryption: false })],
    preReleaseVersions: [res('preReleaseVersions', 'p12', { version: '1.2', platform: 'IOS' }), res('preReleaseVersions', 'p11', { version: '1.1', platform: 'IOS' })],
    versions: [res('appStoreVersions', 'v11', { versionString: '1.1', appVersionState: 'READY_FOR_DISTRIBUTION', platform: 'IOS', releaseType: 'MANUAL' })],
    versionBuild: { v11: 'b41' },
    localizations: {
      v11: [res('appStoreVersionLocalizations', 'loc11', { locale: 'en-GB', description: 'A daily word game.', keywords: 'word,game,daily', supportUrl: 'https://example.com/support', whatsNew: 'Fixes.' })],
    },
    appInfo: res('appInfos', 'info1', { state: 'READY_FOR_DISTRIBUTION' }),
    appInfoLocalizations: [res('appInfoLocalizations', 'il1', { locale: 'en-GB', name: 'Lettra', subtitle: 'Daily word game', privacyPolicyUrl: 'https://example.com/privacy' })],
    ageRating: res('ageRatingDeclarations', 'age1', { ...FULL_AGE_RATING }),
    reviewDetails: {},
    reviewAttachments: {},
    screenshotSets: { loc11: [res('appScreenshotSets', 'set11', { screenshotDisplayType: 'APP_IPHONE_67' })] },
    screenshots: { set11: [res('appScreenshots', 'sh1', { fileName: '01.png', assetDeliveryState: { state: 'COMPLETE' } })] },
    iaps: [],
    subscriptionGroups: [],
    subscriptions: {},
    groupVersions: {},
    gameCenter: null,
    gameCenterOn: null,
    customPages: [],
    customPageVersions: {},
    experiments: [],
    hasPrice: true,
    hasAvailability: true,
    reviewSubmissions: [],
    submissionItems: {},
    phasedReleases: {},
    releaseRequests: [],
    betaGroups: [],
    groupBuilds: {},
    groupTesters: {},
    betaAppLocalizations: [],
    betaBuildLocalizations: {},
    betaReviewDetail: res('betaAppReviewDetails', '123', {}),
    betaSubmissions: {},
    betaDetails: {
      b42: res('buildBetaDetails', 'b42', { externalBuildState: 'MISSING_EXPORT_COMPLIANCE', internalBuildState: 'MISSING_EXPORT_COMPLIANCE' }),
      b41: res('buildBetaDetails', 'b41', { externalBuildState: 'IN_BETA_TESTING', internalBuildState: 'IN_BETA_TESTING' }),
    },
    testers: [],
    customerReviews: [],
    reviewResponses: {},
    nextId: 1,
  };
}

const idOf = (rel: any): string => rel?.data?.id;
const one = (list: R[], id: string) => list.find((r) => r.id === id);

function patch(target: R | undefined, body: any) {
  if (!target) return notFound;
  Object.assign(target.attributes, body.data.attributes ?? {});
  return { data: target };
}

export function worldFake(w: World, over: Record<string, SpecHandler> = {}): SpecFake {
  const id = (prefix: string) => `${prefix}${w.nextId++}`;
  const version = (vid: string) => one(w.versions, vid);
  const allLocalizations = () => Object.values(w.localizations).flat();
  // Like Apple: an item's versions come back only when they are asked for with include.
  const gameCenterList = (kind: 'leaderboards' | 'achievements' | 'leaderboardSets' | 'activities' | 'challenges'): SpecHandler => (r) => {
    const items = w.gameCenter?.[kind] ?? [];
    if (!(r.query.get('include') ?? '').split(',').includes('versions')) {
      return { data: items.map((i) => ({ ...i, relationships: {} })) };
    }
    const ids = new Set(items.flatMap((i) => ((i.relationships as any)?.versions?.data ?? []).map((v: any) => v.id)));
    return { data: items, included: (w.gameCenter?.versions ?? []).filter((v) => ids.has(v.id)) };
  };
  /** Everything a submission can carry besides an app version, by the id a submission item points at. */
  const reviewable = (): R[] => [
    ...(w.gameCenter?.versions ?? []),
    ...Object.values(w.groupVersions).flat(),
    ...Object.values(w.customPageVersions).flat(),
    ...w.experiments,
  ];
  const handlers: Record<string, SpecHandler> = {
    apps_get_collection: (r) => {
      const bundle = r.query.get('filter[bundleId]');
      const name = r.query.get('filter[name]');
      const hit = (!bundle || bundle === w.app.attributes.bundleId) && (!name || name === w.app.attributes.name);
      return { data: hit ? [w.app] : [] };
    },
    apps_get_instance: () => ({ data: w.app }),
    apps_update_instance: (r) => patch(w.app, r.body),

    builds_get_collection: (r) => {
      const wanted = r.query.get('filter[preReleaseVersion.version]');
      const ids = r.query.get('filter[id]')?.split(',');
      let data = [...w.builds].sort((a, b) => String(b.attributes.uploadedDate).localeCompare(String(a.attributes.uploadedDate)));
      if (ids) data = data.filter((b) => ids.includes(b.id));
      if (wanted) data = data.filter((b) => wanted.split(',').includes(String(one(w.preReleaseVersions, idOf(b.relationships!.preReleaseVersion))?.attributes.version)));
      return { data, included: w.preReleaseVersions };
    },
    builds_get_instance: (r) => {
      const b = one(w.builds, r.pathParams.id!);
      return b ? { data: b, included: w.preReleaseVersions } : notFound;
    },
    builds_update_instance: (r) => {
      const detail = w.betaDetails[r.pathParams.id!];
      if (detail?.attributes.externalBuildState === 'MISSING_EXPORT_COMPLIANCE' && typeof r.body.data.attributes?.usesNonExemptEncryption === 'boolean') {
        detail.attributes.externalBuildState = 'READY_FOR_BETA_SUBMISSION';
      }
      return patch(one(w.builds, r.pathParams.id!), r.body);
    },

    apps_app_store_versions_get_to_many_related: () => ({ data: [...w.versions].reverse() }),
    app_store_versions_create_instance: (r) => {
      const vid = id('v');
      const v = res('appStoreVersions', vid, { appVersionState: 'PREPARE_FOR_SUBMISSION', ...r.body.data.attributes });
      const live = w.versions.find((x) => x.attributes.appVersionState === 'READY_FOR_DISTRIBUTION');
      w.versions.push(v);
      w.versionBuild[vid] = null;
      w.appInfo.attributes.state = 'PREPARE_FOR_SUBMISSION';
      // Like Apple, a new version starts with the last version's listing and screenshots, minus "what's new".
      w.localizations[vid] = (live ? w.localizations[live.id] ?? [] : [res('appStoreVersionLocalizations', 'x', { locale: w.app.attributes.primaryLocale })]).map((l) => {
        const lid = id('loc');
        const copy = res('appStoreVersionLocalizations', lid, { ...l.attributes, whatsNew: null });
        w.screenshotSets[lid] = (w.screenshotSets[l.id] ?? []).map((s) => {
          const sid = id('set');
          w.screenshots[sid] = [...(w.screenshots[s.id] ?? [])];
          return res('appScreenshotSets', sid, { ...s.attributes });
        });
        return copy;
      });
      return { data: v };
    },
    app_store_versions_update_instance: (r) => patch(version(r.pathParams.id!), r.body),
    app_store_versions_build_get_to_one_related: (r) => {
      const b = w.versionBuild[r.pathParams.id!];
      return b ? { data: one(w.builds, b) } : { data: null };
    },
    app_store_versions_build_update_to_one_relationship: (r) => {
      w.versionBuild[r.pathParams.id!] = r.body.data.id;
      return undefined;
    },
    app_store_versions_app_store_version_localizations_get_to_many_related: (r) => ({ data: w.localizations[r.pathParams.id!] ?? [] }),
    app_store_version_localizations_update_instance: (r) => patch(one(allLocalizations(), r.pathParams.id!), r.body),
    app_store_version_localizations_create_instance: (r) => {
      const l = res('appStoreVersionLocalizations', id('loc'), { ...r.body.data.attributes });
      (w.localizations[idOf(r.body.data.relationships.appStoreVersion)] ??= []).push(l);
      return { data: l };
    },

    apps_app_infos_get_to_many_related: () => ({ data: [w.appInfo] }),
    app_infos_app_info_localizations_get_to_many_related: () => ({ data: w.appInfoLocalizations }),
    app_info_localizations_update_instance: (r) => patch(one(w.appInfoLocalizations, r.pathParams.id!), r.body),
    app_info_localizations_create_instance: (r) => {
      const l = res('appInfoLocalizations', id('il'), { ...r.body.data.attributes });
      w.appInfoLocalizations.push(l);
      return { data: l };
    },
    app_infos_age_rating_declaration_get_to_one_related: () => ({ data: w.ageRating }),
    age_rating_declarations_update_instance: (r) => {
      // The app info of a live version cannot be changed; a new version brings an editable one.
      if (w.appInfo.attributes.state === 'READY_FOR_DISTRIBUTION') {
        return { status: 409, body: { errors: [{ status: '409', code: 'STATE_ERROR', title: 'The app info is not editable.' }] } };
      }
      return patch(w.ageRating, r.body);
    },

    app_store_versions_app_store_review_detail_get_to_one_related: (r) => {
      const d = w.reviewDetails[r.pathParams.id!];
      return d ? { data: d } : notFound;
    },
    app_store_review_details_create_instance: (r) => {
      const d = res('appStoreReviewDetails', id('rd'), { ...r.body.data.attributes });
      w.reviewDetails[idOf(r.body.data.relationships.appStoreVersion)] = d;
      return { data: d };
    },
    app_store_review_details_update_instance: (r) => patch(Object.values(w.reviewDetails).find((d) => d.id === r.pathParams.id), r.body),
    app_store_review_details_app_store_review_attachments_get_to_many_related: (r) => ({ data: w.reviewAttachments[r.pathParams.id!] ?? [] }),
    app_store_review_attachments_create_instance: (r) => {
      const a = res('appStoreReviewAttachments', id('att'), {
        fileName: r.body.data.attributes.fileName,
        fileSize: r.body.data.attributes.fileSize,
        uploadOperations: [{ method: 'PUT', url: 'https://store.apple.com/attachment', offset: 0, length: r.body.data.attributes.fileSize, requestHeaders: [] }],
        assetDeliveryState: { state: 'AWAITING_UPLOAD' },
      });
      (w.reviewAttachments[idOf(r.body.data.relationships.appStoreReviewDetail)] ??= []).push(a);
      return { data: a };
    },
    app_store_review_attachments_update_instance: (r) => {
      const a = Object.values(w.reviewAttachments).flat().find((x) => x.id === r.pathParams.id);
      if (!a) return notFound;
      if (r.body.data.attributes?.uploaded) a.attributes.assetDeliveryState = { state: 'COMPLETE' };
      return { data: a };
    },
    app_store_review_attachments_get_instance: (r) => {
      const a = Object.values(w.reviewAttachments).flat().find((x) => x.id === r.pathParams.id);
      return a ? { data: a } : notFound;
    },
    app_store_review_attachments_delete_instance: (r) => {
      for (const [k, list] of Object.entries(w.reviewAttachments)) w.reviewAttachments[k] = list.filter((x) => x.id !== r.pathParams.id);
      return { status: 204 };
    },

    app_store_version_localizations_app_screenshot_sets_get_to_many_related: (r) => ({ data: w.screenshotSets[r.pathParams.id!] ?? [] }),
    app_screenshot_sets_app_screenshots_get_to_many_related: (r) => ({ data: w.screenshots[r.pathParams.id!] ?? [] }),

    apps_in_app_purchases_v2_get_to_many_related: () => ({ data: w.iaps }),
    in_app_purchases_v2_versions_get_to_many_related: (r) => ({ data: [res('inAppPurchaseVersions', `${r.pathParams.id}-ver`, { version: 1, state: 'PREPARE_FOR_SUBMISSION' })] }),
    apps_subscription_groups_get_to_many_related: () => ({ data: w.subscriptionGroups }),
    subscription_groups_subscriptions_get_to_many_related: (r) => ({ data: w.subscriptions[r.pathParams.id!] ?? [] }),
    subscriptions_versions_get_to_many_related: (r) => ({ data: [res('subscriptionVersions', `${r.pathParams.id}-ver`, { version: 1, state: 'PREPARE_FOR_SUBMISSION' })] }),

    subscription_groups_versions_get_to_many_related: (r) => {
      const states = r.query.get('filter[state]')?.split(',');
      return { data: (w.groupVersions[r.pathParams.id!] ?? []).filter((v) => !states || states.includes(String(v.attributes.state))) };
    },

    // An app that does not use Game Center has no detail record: Apple answers with data: null, not a 404.
    apps_game_center_detail_get_to_one_related: () => ({
      data: w.gameCenter ? res('gameCenterDetails', 'gc1', { arcadeEnabled: false }, { gameCenterGroup: { data: null } }) : null,
    }),
    game_center_details_game_center_leaderboards_v2_get_to_many_related: gameCenterList('leaderboards'),
    game_center_details_game_center_achievements_v2_get_to_many_related: gameCenterList('achievements'),
    game_center_details_game_center_leaderboard_sets_v2_get_to_many_related: gameCenterList('leaderboardSets'),
    game_center_details_game_center_activities_get_to_many_related: gameCenterList('activities'),
    game_center_details_game_center_challenges_get_to_many_related: gameCenterList('challenges'),
    app_store_versions_game_center_app_version_get_to_one_related: (r) => ({
      data: w.gameCenterOn === null ? null : res('gameCenterAppVersions', `gcv-${r.pathParams.id}`, { enabled: w.gameCenterOn }),
    }),

    apps_app_custom_product_pages_get_to_many_related: () => ({ data: w.customPages }),
    app_custom_product_pages_app_custom_product_page_versions_get_to_many_related: (r) => {
      const states = r.query.get('filter[state]')?.split(',');
      return { data: (w.customPageVersions[r.pathParams.id!] ?? []).filter((v) => !states || states.includes(String(v.attributes.state))) };
    },
    apps_app_store_version_experiments_v2_get_to_many_related: (r) => {
      const states = r.query.get('filter[state]')?.split(',');
      return { data: w.experiments.filter((e) => !states || states.includes(String(e.attributes.state))) };
    },

    apps_app_price_schedule_get_to_one_related: () =>
      w.hasPrice ? { data: res('appPriceSchedules', '123'), included: [res('appPrices', 'price1')] } : notFound,
    apps_app_availability_v2_get_to_one_related: () =>
      w.hasAvailability ? { data: res('appAvailabilities', '123', { availableInNewTerritories: true }) } : notFound,

    review_submissions_get_collection: (r) => {
      const states = r.query.get('filter[state]')?.split(',');
      return { data: w.reviewSubmissions.filter((s) => !states || states.includes(String(s.attributes.state))) };
    },
    review_submissions_create_instance: (r) => {
      const s = res('reviewSubmissions', id('sub'), { platform: r.body.data.attributes?.platform ?? 'IOS', state: 'READY_FOR_REVIEW' });
      w.reviewSubmissions.push(s);
      w.submissionItems[s.id] = [];
      return { data: s };
    },
    review_submission_items_create_instance: (r) => {
      const rel = r.body.data.relationships;
      // Apple refuses something that is already in a submission that is still open.
      const [kind, link] = Object.entries(rel).find(([k]) => k !== 'reviewSubmission') as [string, any];
      const open = w.reviewSubmissions.filter((sub) => !['COMPLETE', 'CANCELING'].includes(String(sub.attributes.state)));
      if (open.some((sub) => (w.submissionItems[sub.id] ?? []).some((i) => idOf((i.relationships as any)?.[kind]) === link.data.id))) {
        return { status: 409, body: { errors: [{ status: '409', code: 'ENTITY_ERROR.RELATIONSHIP.INVALID', title: 'The item is already in a submission.' }] } };
      }
      const item = res('reviewSubmissionItems', id('item'), { state: 'READY_FOR_REVIEW' }, Object.fromEntries(Object.entries(rel).filter(([k]) => k !== 'reviewSubmission')));
      w.submissionItems[idOf(rel.reviewSubmission)]!.push(item);
      // Seen on a real account: a Game Center version put into an unsent submission becomes ready for review.
      for (const v of w.gameCenter?.versions ?? []) if (v.id === link.data.id) v.attributes.state = 'READY_FOR_REVIEW';
      return { data: item };
    },
    review_submissions_items_get_to_many_related: (r) => {
      // Like Apple: a relationship carries its data only when it is asked for with include.
      const included = (r.query.get('include') ?? '').split(',');
      return {
        data: (w.submissionItems[r.pathParams.id!] ?? []).map((item) => ({
          ...item,
          relationships: Object.fromEntries(Object.entries(item.relationships ?? {}).map(([k, v]) => [k, included.includes(k) ? v : {}])),
        })),
      };
    },
    review_submissions_update_instance: (r) => {
      const s = one(w.reviewSubmissions, r.pathParams.id!);
      if (!s) return notFound;
      const a = r.body.data.attributes ?? {};
      const items = w.submissionItems[s.id] ?? [];
      const versionIds = items.map((i) => idOf((i.relationships as any)?.appStoreVersion)).filter(Boolean);
      if (a.submitted) {
        s.attributes.state = 'WAITING_FOR_REVIEW';
        s.attributes.submittedDate = '2026-12-02T12:00:00Z';
        for (const v of versionIds) version(v)!.attributes.appVersionState = 'WAITING_FOR_REVIEW';
        const sent = new Set(items.flatMap((i) => Object.values((i.relationships ?? {}) as Record<string, any>).map(idOf)));
        for (const thing of reviewable()) if (sent.has(thing.id)) thing.attributes.state = 'WAITING_FOR_REVIEW';
      }
      if (a.canceled) {
        s.attributes.state = 'CANCELING';
        for (const v of versionIds) version(v)!.attributes.appVersionState = 'DEVELOPER_REJECTED';
      }
      return { data: s };
    },

    app_store_version_release_requests_create_instance: (r) => {
      const vid = idOf(r.body.data.relationships.appStoreVersion);
      w.releaseRequests.push(vid);
      version(vid)!.attributes.appVersionState = 'READY_FOR_DISTRIBUTION';
      return { data: res('appStoreVersionReleaseRequests', id('rr')) };
    },
    app_store_versions_app_store_version_phased_release_get_to_one_related: (r) => {
      const p = w.phasedReleases[r.pathParams.id!];
      return p ? { data: p } : notFound;
    },
    app_store_version_phased_releases_create_instance: (r) => {
      const p = res('appStoreVersionPhasedReleases', id('ph'), { phasedReleaseState: r.body.data.attributes?.phasedReleaseState ?? 'INACTIVE' });
      w.phasedReleases[idOf(r.body.data.relationships.appStoreVersion)] = p;
      return { data: p };
    },
    app_store_version_phased_releases_update_instance: (r) => patch(Object.values(w.phasedReleases).find((p) => p.id === r.pathParams.id), r.body),

    // TestFlight
    builds_build_beta_detail_get_to_one_related: (r) => {
      const d = w.betaDetails[r.pathParams.id!];
      return d ? { data: d } : notFound;
    },
    builds_beta_app_review_submission_get_to_one_related: (r) => {
      const sub = w.betaSubmissions[r.pathParams.id!];
      return sub ? { data: sub } : notFound;
    },
    beta_app_review_submissions_create_instance: (r) => {
      const buildId = idOf(r.body.data.relationships.build);
      const sub = res('betaAppReviewSubmissions', id('bsub'), { betaReviewState: 'WAITING_FOR_REVIEW' });
      w.betaSubmissions[buildId] = sub;
      if (w.betaDetails[buildId]) w.betaDetails[buildId]!.attributes.externalBuildState = 'WAITING_FOR_BETA_REVIEW';
      return { data: sub };
    },
    apps_beta_groups_get_to_many_related: () => ({ data: w.betaGroups }),
    beta_groups_create_instance: (r) => {
      const a = r.body.data.attributes;
      const g = res('betaGroups', id('grp'), { isInternalGroup: false, publicLinkEnabled: false, ...a });
      if (a.publicLinkEnabled) g.attributes.publicLink = 'https://testflight.apple.com/join/AbCd1234';
      w.betaGroups.push(g);
      w.groupBuilds[g.id] = [];
      w.groupTesters[g.id] = [];
      return { data: g };
    },
    beta_groups_update_instance: (r) => {
      const g = one(w.betaGroups, r.pathParams.id!);
      if (g && r.body.data.attributes?.publicLinkEnabled) g.attributes.publicLink = 'https://testflight.apple.com/join/AbCd1234';
      return patch(g, r.body);
    },
    beta_groups_builds_get_to_many_related: (r) => ({ data: (w.groupBuilds[r.pathParams.id!] ?? []).map((b) => one(w.builds, b)!) }),
    beta_groups_builds_create_to_many_relationship: (r) => {
      for (const b of r.body.data) if (!w.groupBuilds[r.pathParams.id!]!.includes(b.id)) w.groupBuilds[r.pathParams.id!]!.push(b.id);
      return undefined;
    },
    beta_groups_beta_testers_get_to_many_related: (r) => ({ data: w.groupTesters[r.pathParams.id!] ?? [] }),
    beta_testers_create_instance: (r) => {
      const t = res('betaTesters', id('tester'), { inviteType: 'EMAIL', state: 'INVITED', ...r.body.data.attributes });
      w.testers.push(t);
      for (const g of r.body.data.relationships?.betaGroups?.data ?? []) w.groupTesters[g.id]!.push(t);
      return { data: t };
    },
    beta_testers_get_collection: (r) => {
      const emails = r.query.get('filter[email]')?.split(',');
      const group = r.query.get('filter[betaGroups]');
      const pool = group ? (w.groupTesters[group] ?? []) : w.testers;
      return { data: pool.filter((t) => !emails || emails.includes(String(t.attributes.email))) };
    },
    beta_groups_beta_testers_delete_to_many_relationship: (r) => {
      const gone = new Set(r.body.data.map((t: any) => t.id));
      w.groupTesters[r.pathParams.id!] = (w.groupTesters[r.pathParams.id!] ?? []).filter((t) => !gone.has(t.id));
      return undefined;
    },
    apps_beta_app_localizations_get_to_many_related: () => ({ data: w.betaAppLocalizations }),
    beta_app_localizations_create_instance: (r) => {
      const l = res('betaAppLocalizations', id('bal'), { ...r.body.data.attributes });
      w.betaAppLocalizations.push(l);
      return { data: l };
    },
    beta_app_localizations_update_instance: (r) => patch(one(w.betaAppLocalizations, r.pathParams.id!), r.body),
    builds_beta_build_localizations_get_to_many_related: (r) => ({ data: w.betaBuildLocalizations[r.pathParams.id!] ?? [] }),
    beta_build_localizations_create_instance: (r) => {
      const l = res('betaBuildLocalizations', id('bbl'), { ...r.body.data.attributes });
      (w.betaBuildLocalizations[idOf(r.body.data.relationships.build)] ??= []).push(l);
      return { data: l };
    },
    beta_build_localizations_update_instance: (r) => patch(Object.values(w.betaBuildLocalizations).flat().find((l) => l.id === r.pathParams.id), r.body),
    apps_beta_app_review_detail_get_to_one_related: () => ({ data: w.betaReviewDetail }),
    beta_app_review_details_update_instance: (r) => patch(w.betaReviewDetail, r.body),

    // Customer reviews
    apps_customer_reviews_get_to_many_related: () => ({ data: w.customerReviews, included: Object.values(w.reviewResponses) }),
    customer_reviews_get_instance: (r) => {
      const review = one(w.customerReviews, r.pathParams.id!);
      return review ? { data: review } : notFound;
    },
    customer_review_responses_create_instance: (r) => {
      const reviewId = idOf(r.body.data.relationships.review);
      const response = res('customerReviewResponses', id('resp'), { ...r.body.data.attributes, state: 'PENDING_PUBLISH' });
      w.reviewResponses[reviewId] = response;
      return { data: response };
    },
    ...over,
  };
  return specFake(handlers);
}
