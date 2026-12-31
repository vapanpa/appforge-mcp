import { z } from 'zod';
import { callOperation, listAll } from '../api/op.js';
import { defineTool, type Tool } from '../core/tool.js';
import { checkText, FIELD_LIMITS, type TextField } from '../profile/text.js';
import { EDITABLE_STATES, getAppInfo, listVersions, recentBuilds, sameVersion, stateWords, type Resource } from './lookup.js';
import { appInput, openSubmissions, optionalProjectDir, resolveApp } from './release.js';
import { listGameCenter } from './extras.js';
import { listPurchases } from './release-core.js';
import type { Deps } from '../core/deps.js';

const VERSION_FIELDS = ['description', 'keywords', 'promotionalText', 'whatsNew', 'supportUrl', 'marketingUrl'] as const;
const INFO_FIELDS = ['name', 'subtitle', 'privacyPolicyUrl'] as const;
const CHECKED: Partial<Record<string, TextField>> = {
  name: 'name',
  subtitle: 'subtitle',
  description: 'description',
  keywords: 'keywords',
  promotionalText: 'promotional-text',
  whatsNew: 'whats-new',
};

const localeText = z
  .object({
    name: z.string().optional().describe('App name, at most 30 characters'),
    subtitle: z.string().optional().describe('At most 30 characters'),
    privacyPolicyUrl: z.string().optional(),
    description: z.string().optional().describe('At most 4,000 characters, plain text'),
    keywords: z.string().optional().describe('Comma-separated, at most 100 characters in all'),
    promotionalText: z.string().optional().describe('At most 170 characters'),
    whatsNew: z.string().optional().describe('Release notes, at most 4,000 characters, plain text'),
    supportUrl: z.string().optional(),
    marketingUrl: z.string().optional(),
  })
  .strict();

function complianceLabel(value: boolean | undefined): string {
  if (value === true) return 'answered: uses non-exempt encryption';
  if (value === false) return 'answered: no non-exempt encryption';
  return 'not answered';
}

async function versionLocalizations(deps: Deps, versionId: string): Promise<Resource[]> {
  return (
    await listAll<Resource>(deps, 'app_store_versions_app_store_version_localizations_get_to_many_related', {
      pathParams: { id: versionId },
      query: { limit: 200 },
    })
  ).data;
}

async function infoLocalizations(deps: Deps, appInfoId: string): Promise<Resource[]> {
  return (
    await listAll<Resource>(deps, 'app_infos_app_info_localizations_get_to_many_related', {
      pathParams: { id: appInfoId },
      query: { limit: 200 },
    })
  ).data;
}

const byLocale = (list: Resource[], locale: string) => list.find((l) => l.attributes?.locale === locale);

export const listingTools: Tool[] = [
  defineTool({
    name: 'apps_list',
    description: 'List the apps this App Store Connect key can see.',
    effect: 'read',
    input: z.object({}),
    handler: async (_args, deps) => {
      const { data, moreAvailable } = await listAll<Resource>(deps, 'apps_get_collection', { query: { limit: 200, sort: 'name' } }, 5);
      return {
        apps: data.map((a) => ({
          name: String(a.attributes?.name ?? ''),
          bundleId: String(a.attributes?.bundleId ?? ''),
          id: a.id,
          primaryLocale: String(a.attributes?.primaryLocale ?? ''),
        })),
        ...(moreAvailable ? { note: 'There are more apps than fit here. Use asc_call with apps_get_collection and a filter.' } : {}),
      };
    },
  }),
  defineTool({
    name: 'app_overview',
    description: "One app at a glance: its versions and their states, recent builds, in-app purchases and subscriptions, Game Center items, and anything with App Review.",
    effect: 'read',
    input: z.object({ app: appInput, projectDir: optionalProjectDir }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const versions = (await listVersions(deps, app.id)).slice(0, 5);
      const builds = (await recentBuilds(deps, app.id, { limit: 5 })).filter((b) => !b.expired);
      const purchases = await listPurchases(deps, app.id);
      const submissions = await openSubmissions(deps, app.id, ['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES']);
      const gameCenter = await listGameCenter(deps, app.id);
      return {
        app: app.name,
        bundleId: app.bundleId,
        id: app.id,
        primaryLocale: app.primaryLocale,
        versions: versions.map((v) => ({ version: v.versionString, state: stateWords(v.state) })),
        builds: builds.map((b) => ({
          buildNumber: b.buildNumber,
          version: b.version,
          state: stateWords(b.state),
          uploaded: b.uploaded,
          exportCompliance: complianceLabel(b.usesNonExemptEncryption),
        })),
        purchases: purchases.map((p) => ({ kind: p.kind, name: p.name, productId: p.productId, state: stateWords(p.state) })),
        ...(gameCenter ? { gameCenter: gameCenter.map((i) => ({ kind: i.kind, name: i.name, id: i.vendorId, state: stateWords(i.state) })) } : {}),
        submissions: submissions.map((s) => ({ id: s.id, state: stateWords(String(s.attributes?.state ?? '')) })),
      };
    },
  }),
  defineTool({
    name: 'listing_get',
    description:
      "All the App Store listing text for a version, every language at once: name, subtitle, description, keywords, promotional text, what's new and the URLs, with the limits and what is still missing. Uses the version open for editing, or the newest one.",
    effect: 'read',
    input: z.object({ app: appInput, projectDir: optionalProjectDir, version: z.string().optional() }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const versions = await listVersions(deps, app.id);
      const version = args.version
        ? versions.find((v) => sameVersion(v.versionString, args.version!))
        : (versions.find((v) => EDITABLE_STATES.includes(v.state)) ?? versions[0]);
      if (!version) throw new Error(args.version ? `${app.name} has no version ${args.version}.` : `${app.name} has no versions yet.`);
      const isUpdate = versions.some((v) => v.state === 'READY_FOR_DISTRIBUTION' && v.id !== version.id);
      const info = await getAppInfo(deps, app.id);
      const infoLocs = info ? await infoLocalizations(deps, info.id) : [];
      const locales: Record<string, Record<string, unknown>> = {};
      const missing: string[] = [];
      for (const loc of await versionLocalizations(deps, version.id)) {
        const locale = String(loc.attributes?.locale ?? '');
        const infoLoc = byLocale(infoLocs, locale);
        const entry: Record<string, unknown> = {};
        for (const f of INFO_FIELDS) entry[f] = infoLoc?.attributes?.[f] ?? null;
        for (const f of VERSION_FIELDS) entry[f] = loc.attributes?.[f] ?? null;
        locales[locale] = entry;
        const required = ['description', 'keywords', 'supportUrl', ...(isUpdate ? ['whatsNew'] : []), 'privacyPolicyUrl'];
        for (const f of required) if (!entry[f]) missing.push(`${locale}: ${f}`);
      }
      return {
        app: app.name,
        version: version.versionString,
        state: stateWords(version.state),
        editable: EDITABLE_STATES.includes(version.state),
        locales,
        limits: { name: 30, subtitle: 30, keywords: 100, description: 4000, whatsNew: 4000, promotionalText: 170 },
        missing,
      };
    },
  }),
  defineTool({
    name: 'listing_set',
    description:
      "Write App Store listing text on the version that is open for editing, for several languages in one call. Checks every text against Apple's limits and for markdown first, and changes nothing if any fails. Adds a language when it is new. Only fields that are given are touched.",
    effect: 'draft',
    input: z.object({
      app: appInput,
      projectDir: optionalProjectDir,
      locales: z.record(z.string(), localeText).describe('Keyed by language such as en-US: the fields to set for it'),
    }),
    handler: async (args, deps) => {
      const problems: string[] = [];
      for (const [locale, fields] of Object.entries(args.locales)) {
        for (const [field, value] of Object.entries(fields)) {
          const kind = CHECKED[field];
          if (!kind || typeof value !== 'string') continue;
          for (const problem of checkText(value, kind).problems) problems.push(`- ${locale} ${field}: ${problem}`);
        }
      }
      if (problems.length > 0) throw new Error(`Nothing was changed. Fix these first:\n${problems.join('\n')}`);

      const app = await resolveApp(deps, args);
      const version = (await listVersions(deps, app.id)).find((v) => EDITABLE_STATES.includes(v.state));
      if (!version) {
        throw new Error(`${app.name} has no version open for editing. Create the next version first (release_prepare does this).`);
      }
      const locs = await versionLocalizations(deps, version.id);
      const info = await getAppInfo(deps, app.id);
      let infoLocs = info ? await infoLocalizations(deps, info.id) : [];
      const changed: string[] = [];
      const unchanged: string[] = [];
      const describe = (locale: string, field: string, before: unknown, value: string) =>
        `${locale}: ${field} ${before ? 'changed' : 'set'} (${value.length} characters)`;

      for (const [locale, fields] of Object.entries(args.locales)) {
        const versionFields = VERSION_FIELDS.filter((f) => fields[f] !== undefined);
        const existing = byLocale(locs, locale);
        if (!existing) {
          await callOperation(deps, 'app_store_version_localizations_create_instance', {
            body: {
              data: {
                type: 'appStoreVersionLocalizations',
                attributes: { locale, ...Object.fromEntries(versionFields.map((f) => [f, fields[f]])) },
                relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } },
              },
            },
          });
          changed.push(`${locale}: language added${versionFields.length ? ` with ${versionFields.join(', ')}` : ''}`);
          if (info) infoLocs = await infoLocalizations(deps, info.id);
        } else {
          const attributes: Record<string, string> = {};
          for (const f of versionFields) {
            const value = fields[f]!;
            if (existing.attributes?.[f] === value) unchanged.push(`${locale}: ${f}`);
            else {
              attributes[f] = value;
              changed.push(describe(locale, f, existing.attributes?.[f], value));
            }
          }
          if (Object.keys(attributes).length > 0) {
            await callOperation(deps, 'app_store_version_localizations_update_instance', {
              pathParams: { id: existing.id },
              body: { data: { type: 'appStoreVersionLocalizations', id: existing.id, attributes } },
            });
          }
        }

        const infoFields = INFO_FIELDS.filter((f) => fields[f] !== undefined);
        if (infoFields.length === 0) continue;
        if (!info) throw new Error(`App Store Connect returned no app information record for ${app.name}, so the name, subtitle and privacy policy URL were not written.`);
        const infoLoc = byLocale(infoLocs, locale);
        const attributes: Record<string, string> = {};
        for (const f of infoFields) {
          const value = fields[f]!;
          if (infoLoc?.attributes?.[f] === value) unchanged.push(`${locale}: ${f}`);
          else {
            attributes[f] = value;
            changed.push(describe(locale, f, infoLoc?.attributes?.[f], value));
          }
        }
        if (Object.keys(attributes).length === 0) continue;
        if (infoLoc) {
          await callOperation(deps, 'app_info_localizations_update_instance', {
            pathParams: { id: infoLoc.id },
            body: { data: { type: 'appInfoLocalizations', id: infoLoc.id, attributes } },
          });
        } else {
          if (!attributes.name) throw new Error(`${locale} is a new language for the app information, which needs a name. Pass name for ${locale}. Changes made so far: ${changed.slice(0, -infoFields.length).join('; ') || 'none'}.`);
          await callOperation(deps, 'app_info_localizations_create_instance', {
            body: {
              data: {
                type: 'appInfoLocalizations',
                attributes: { locale, ...attributes },
                relationships: { appInfo: { data: { type: 'appInfos', id: info.id } } },
              },
            },
          });
        }
      }
      return { app: app.name, version: version.versionString, changed, unchanged };
    },
  }),
  defineTool({
    name: 'compliance_set',
    description:
      "Answer the export compliance question on a build: whether it uses encryption that is not exempt. Most apps that only use HTTPS answer no. Uses the newest build unless a build number is given.",
    effect: 'draft',
    input: z.object({
      app: appInput,
      projectDir: optionalProjectDir,
      usesNonExemptEncryption: z.boolean(),
      buildNumber: z.string().optional().describe('Default: the newest build'),
    }),
    handler: async (args, deps) => {
      const app = await resolveApp(deps, args);
      const builds = await recentBuilds(deps, app.id, { limit: 20 });
      const build = args.buildNumber ? builds.find((b) => b.buildNumber === args.buildNumber) : builds[0];
      if (!build) {
        throw new Error(args.buildNumber ? `${app.name} has no build ${args.buildNumber} among its recent builds.` : `${app.name} has no builds yet.`);
      }
      await callOperation(deps, 'builds_update_instance', {
        pathParams: { id: build.id },
        body: { data: { type: 'builds', id: build.id, attributes: { usesNonExemptEncryption: args.usesNonExemptEncryption } } },
      });
      return { app: app.name, build: build.buildNumber, version: build.version, exportCompliance: complianceLabel(args.usesNonExemptEncryption) };
    },
  }),
];
