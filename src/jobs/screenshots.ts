import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import { callOperation, listAll } from '../api/op.js';
import { waitForAsset } from '../api/upload.js';
import { expandPath } from '../core/accounts.js';
import type { Deps } from '../core/deps.js';
import { defineTool, type Tool } from '../core/tool.js';
import { uploadFile } from '../core/upload/chunks.js';
import { EDITABLE_STATES, findApp, findVersion, listVersions, stateWords, type Resource, type VersionRef, type AppRef } from './lookup.js';

/** Portrait pixel sizes for each App Store screenshot slot. Landscape is the same, turned. */
const SIZES: Record<string, [number, number][]> = {
  APP_IPHONE_67: [[1290, 2796], [1320, 2868], [1260, 2736]],
  APP_IPHONE_65: [[1284, 2778], [1242, 2688]],
  APP_IPHONE_61: [[1179, 2556], [1170, 2532], [1206, 2622]],
  APP_IPHONE_58: [[1125, 2436]],
  APP_IPHONE_55: [[1242, 2208]],
  APP_IPHONE_47: [[750, 1334]],
  APP_IPHONE_40: [[640, 1136], [640, 1096]],
  APP_IPHONE_35: [[640, 960], [640, 920]],
  APP_IPAD_PRO_3GEN_129: [[2048, 2732], [2064, 2752]],
  APP_IPAD_PRO_3GEN_11: [[1668, 2388], [1668, 2420], [1488, 2266]],
  APP_IPAD_105: [[1668, 2224]],
  APP_IPAD_97: [[1536, 2048], [1536, 2008], [768, 1024]],
  APP_DESKTOP: [[800, 1280], [900, 1440], [1600, 2560], [1800, 2880]],
  APP_WATCH_ULTRA: [[410, 502], [422, 514]],
  APP_WATCH_SERIES_10: [[416, 496]],
  APP_WATCH_SERIES_7: [[396, 484]],
  APP_WATCH_SERIES_4: [[368, 448]],
  APP_WATCH_SERIES_3: [[312, 390]],
  APP_APPLE_TV: [[1080, 1920], [2160, 3840]],
};
const MAX_PER_SET = 10;

export function displayTypeForSize(width: number, height: number): string | undefined {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  for (const [type, sizes] of Object.entries(SIZES)) {
    if (sizes.some(([w, h]) => w === short && h === long)) return type;
  }
  return undefined;
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}

async function editableVersion(deps: Deps, app: AppRef, versionString?: string): Promise<VersionRef> {
  const version = await findVersion(deps, app.id, versionString ? { versionString } : { editable: true });
  if (!version) {
    throw new Error(
      versionString
        ? `${app.name} has no version ${versionString}.`
        : `${app.name} has no version open for editing. Create the next version first (release_prepare does this).`,
    );
  }
  if (!EDITABLE_STATES.includes(version.state)) {
    throw new Error(
      `${app.name} ${version.versionString} is ${stateWords(version.state)}, so its screenshots cannot be changed. Screenshots go on the version open for editing.`,
    );
  }
  return version;
}

/** Where a set of screenshots lives: a version's listing, a custom product page, or a treatment of a product page test. */
interface Place {
  /** How the result names it, such as { version: '1.2' }. */
  label: Record<string, string>;
  state: string;
  localizations: Resource[];
  /** Lists the screenshot sets of one of its localizations. */
  setsOperation: string;
  /** The relationship and type a new set is created with. */
  relationship: string;
  localizationType: string;
  missingLocale: (locale: string) => string;
}

interface PlaceArgs {
  version?: string | undefined;
  customPage?: string | undefined;
  treatment?: string | undefined;
}

/** States in which a custom product page version or a product page test can still be changed. */
const OPEN_STATES = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'REJECTED'];

const many = async (deps: Deps, operation: string, id: string, limit = 200): Promise<Resource[]> =>
  (await listAll<Resource>(deps, operation, { pathParams: { id }, query: { limit } })).data;

const named = (list: Resource[], ref: string): Resource[] => {
  const wanted = ref.trim().toLowerCase();
  return list.filter((r) => r.id === ref.trim() || String(r.attributes?.name ?? '').toLowerCase() === wanted);
};

async function versionPlace(deps: Deps, app: AppRef, versionString: string | undefined, forChange: boolean): Promise<Place> {
  let version: VersionRef | undefined;
  if (forChange) version = await editableVersion(deps, app, versionString);
  else if (versionString) version = await findVersion(deps, app.id, { versionString });
  else version = (await findVersion(deps, app.id, { editable: true })) ?? (await listVersions(deps, app.id))[0];
  if (!version) throw new Error(versionString ? `${app.name} has no version ${versionString}.` : `${app.name} has no versions yet.`);
  return {
    label: { version: version.versionString },
    state: version.state,
    localizations: await many(deps, 'app_store_versions_app_store_version_localizations_get_to_many_related', version.id),
    setsOperation: 'app_store_version_localizations_app_screenshot_sets_get_to_many_related',
    relationship: 'appStoreVersionLocalization',
    localizationType: 'appStoreVersionLocalizations',
    missingLocale: (locale) => `Version ${version.versionString} of ${app.name} has no ${locale} listing yet. Add it with listing_set first.`,
  };
}

async function customPagePlace(deps: Deps, app: AppRef, ref: string, forChange: boolean): Promise<Place> {
  const pages = await many(deps, 'apps_app_custom_product_pages_get_to_many_related', app.id);
  const page = named(pages, ref)[0];
  if (!page) {
    const names = pages.map((p) => String(p.attributes?.name ?? p.id)).join(', ');
    throw new Error(`${app.name} has no custom product page called ${ref}.${names ? ` It has: ${names}.` : ' It has none yet.'}`);
  }
  const name = String(page.attributes?.name ?? page.id);
  const versions = await many(deps, 'app_custom_product_pages_app_custom_product_page_versions_get_to_many_related', page.id, 50);
  const open = versions.find((v) => OPEN_STATES.includes(String(v.attributes?.state ?? '')));
  const newest = [...versions].sort((a, b) => Number(b.attributes?.version ?? 0) - Number(a.attributes?.version ?? 0))[0];
  const version = open ?? newest;
  if (!version) throw new Error(`The custom product page ${name} has no version yet.`);
  const state = String(version.attributes?.state ?? '');
  if (forChange && !open) {
    throw new Error(
      `The custom product page ${name} has no version open for editing: its newest is ${stateWords(state)}. Create a new version of the page first (asc_call with app_custom_product_page_versions_create_instance).`,
    );
  }
  return {
    label: { customPage: name },
    state,
    localizations: await many(deps, 'app_custom_product_page_versions_app_custom_product_page_localizations_get_to_many_related', version.id),
    setsOperation: 'app_custom_product_page_localizations_app_screenshot_sets_get_to_many_related',
    relationship: 'appCustomProductPageLocalization',
    localizationType: 'appCustomProductPageLocalizations',
    missingLocale: (locale) =>
      `The custom product page ${name} has no ${locale} listing yet. Add it with asc_call and app_custom_product_page_localizations_create_instance.`,
  };
}

async function treatmentPlace(deps: Deps, app: AppRef, ref: string, forChange: boolean): Promise<Place> {
  const tests = await many(deps, 'apps_app_store_version_experiments_v2_get_to_many_related', app.id, 50);
  const found: { test: Resource; treatment: Resource }[] = [];
  const all: string[] = [];
  for (const test of tests) {
    const treatments = await many(deps, 'app_store_version_experiments_v2_app_store_version_experiment_treatments_get_to_many_related', test.id, 50);
    all.push(...treatments.map((t) => String(t.attributes?.name ?? t.id)));
    for (const treatment of named(treatments, ref)) found.push({ test, treatment });
  }
  // The same treatment name in a finished test and a new one means the new one.
  const open = found.filter((f) => OPEN_STATES.includes(String(f.test.attributes?.state ?? '')));
  const matches = open.length > 0 ? open : found;
  if (matches.length === 0) {
    throw new Error(
      `${app.name} has no product page test with a treatment called ${ref}.${all.length ? ` Its treatments: ${[...new Set(all)].join(', ')}.` : ' It has no tests yet.'}`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `More than one test has a treatment called ${ref}: ${matches.map((m) => String(m.test.attributes?.name ?? m.test.id)).join(', ')}. Pass the treatment's ID instead.`,
    );
  }
  const { test, treatment } = matches[0]!;
  const testName = String(test.attributes?.name ?? test.id);
  const name = String(treatment.attributes?.name ?? treatment.id);
  const state = String(test.attributes?.state ?? '');
  if (forChange && !OPEN_STATES.includes(state)) {
    throw new Error(`The test ${testName} is ${stateWords(state)}, so the screenshots of its treatment ${name} cannot be changed.`);
  }
  return {
    label: { test: testName, treatment: name },
    state,
    localizations: await many(deps, 'app_store_version_experiment_treatments_app_store_version_experiment_treatment_localizations_get_to_many_related', treatment.id),
    setsOperation: 'app_store_version_experiment_treatment_localizations_app_screenshot_sets_get_to_many_related',
    relationship: 'appStoreVersionExperimentTreatmentLocalization',
    localizationType: 'appStoreVersionExperimentTreatmentLocalizations',
    missingLocale: (locale) =>
      `The treatment ${name} has no ${locale} listing yet. Add it with asc_call and app_store_version_experiment_treatment_localizations_create_instance.`,
  };
}

/** forChange: the place must be open for editing, because something is about to be written to it. */
async function findPlace(deps: Deps, app: AppRef, args: PlaceArgs, forChange: boolean): Promise<Place> {
  if ([args.version, args.customPage, args.treatment].filter((v) => v !== undefined).length > 1) {
    throw new Error('Name one place: a version, a custom product page or a treatment.');
  }
  if (args.customPage !== undefined) return customPagePlace(deps, app, args.customPage, forChange);
  if (args.treatment !== undefined) return treatmentPlace(deps, app, args.treatment, forChange);
  return versionPlace(deps, app, args.version, forChange);
}

const placeInputs = {
  version: z.string().optional().describe('Version string. Default: the version open for editing'),
  customPage: z.string().optional().describe('Instead of a version: the name or ID of a custom product page'),
  treatment: z.string().optional().describe('Instead of a version: the name or ID of a treatment in a product page test'),
};

async function screenshotsIn(deps: Deps, setId: string): Promise<Resource[]> {
  return (
    await listAll<Resource>(deps, 'app_screenshot_sets_app_screenshots_get_to_many_related', {
      pathParams: { id: setId },
      query: { limit: 50 },
    })
  ).data;
}

const uploadInput = z.object({
  app: z.string().describe('Bundle ID, app name or numeric app ID'),
  dir: z.string().describe('Folder of .png or .jpg screenshots; uploaded in file-name order'),
  locale: z.string().optional().describe("Such as en-US. Default: the app's primary language"),
  ...placeInputs,
  displayType: z.string().optional().describe('Device slot such as APP_IPHONE_67, when the size alone does not say'),
  replace: z.boolean().optional().describe('Remove the screenshots already in each slot first. Default false: add to them'),
});

export const screenshotTools: Tool[] = [
  defineTool({
    name: 'screenshots_upload',
    description:
      'Upload a folder of screenshots to the version that is open for editing, or to a custom product page or a treatment of a product page test that has not been submitted. Works out the device slot from each image size, creates the slot if needed, uploads, commits and checks that Apple accepted each image. Adds to what is there unless replace is true. Nothing here touches anything live.',
    effect: 'draft',
    input: uploadInput,
    handler: async (args, deps) => {
      const dir = expandPath(deps, args.dir);
      let names: string[];
      try {
        names = readdirSync(dir).filter((n) => /\.(png|jpe?g)$/i.test(n)).sort(naturalCompare);
      } catch {
        throw new Error(`There is no folder at ${dir}.`);
      }
      if (names.length === 0) throw new Error(`${dir} has no .png or .jpg files.`);

      // Work out every slot before touching App Store Connect.
      const bySlot = new Map<string, { name: string; path: string; size: number }[]>();
      for (const name of names) {
        const path = join(dir, name);
        let slot = args.displayType;
        if (!slot) {
          const meta = await sharp(path).metadata();
          slot = displayTypeForSize(meta.width ?? 0, meta.height ?? 0);
          if (!slot) {
            throw new Error(
              `${name} is ${meta.width} x ${meta.height}, which is not a screenshot size I recognise. Pass displayType to say which device it is for.`,
            );
          }
        }
        const list = bySlot.get(slot) ?? [];
        list.push({ name, path, size: statSync(path).size });
        bySlot.set(slot, list);
      }

      const app = await findApp(deps, args.app);
      const place = await findPlace(deps, app, args, true);
      const locale = args.locale ?? app.primaryLocale;
      const localization = place.localizations.find((l) => l.attributes?.locale === locale);
      if (!localization) throw new Error(place.missingLocale(locale));
      const sets = await many(deps, place.setsOperation, localization.id, 50);
      const current = new Map<string, { setId: string; shots: Resource[] }>();
      for (const [slot, files] of bySlot) {
        const set = sets.find((s) => s.attributes?.screenshotDisplayType === slot);
        const shots = set ? await screenshotsIn(deps, set.id) : [];
        const total = files.length + (args.replace ? 0 : shots.length);
        if (total > MAX_PER_SET) {
          throw new Error(`${slot} would have ${total} screenshots, and Apple allows ${MAX_PER_SET}. Use replace, or upload fewer.`);
        }
        if (set) current.set(slot, { setId: set.id, shots });
      }

      const removed: { file: string; displayType: string }[] = [];
      const uploaded: { file: string; displayType: string; state: string; problem?: string }[] = [];
      for (const [slot, files] of bySlot) {
        let setId = current.get(slot)?.setId;
        if (!setId) {
          const { body } = await callOperation(deps, 'app_screenshot_sets_create_instance', {
            body: {
              data: {
                type: 'appScreenshotSets',
                attributes: { screenshotDisplayType: slot },
                relationships: { [place.relationship]: { data: { type: place.localizationType, id: localization.id } } },
              },
            },
          });
          setId = String(body.data.id);
        } else if (args.replace) {
          for (const shot of current.get(slot)!.shots) {
            await callOperation(deps, 'app_screenshots_delete_instance', { pathParams: { id: shot.id } });
            removed.push({ file: String(shot.attributes?.fileName ?? shot.id), displayType: slot });
          }
        }
        for (const file of files) {
          const { body } = await callOperation(deps, 'app_screenshots_create_instance', {
            body: {
              data: {
                type: 'appScreenshots',
                attributes: { fileName: file.name, fileSize: file.size },
                relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: setId } } },
              },
            },
          });
          const id = String(body.data.id);
          try {
            const { md5 } = await uploadFile(deps, file.path, body.data.attributes?.uploadOperations ?? []);
            await callOperation(deps, 'app_screenshots_update_instance', {
              pathParams: { id },
              body: { data: { type: 'appScreenshots', id, attributes: { uploaded: true, sourceFileChecksum: md5 } } },
            });
          } catch (err) {
            // Do not leave a reserved, empty screenshot behind in the set.
            const cleaned = await callOperation(deps, 'app_screenshots_delete_instance', { pathParams: { id } }).then(
              () => true,
              () => false,
            );
            const list = (items: { file: string }[]) => items.map((i) => i.file).join(', ');
            throw new Error(
              `Stopped at ${file.name}: ${err instanceof Error ? err.message : String(err)}` +
                (removed.length ? ` Removed before that: ${list(removed)}.` : '') +
                (uploaded.length ? ` Uploaded before that: ${list(uploaded)}.` : '') +
                (cleaned ? '' : ` An unfinished screenshot (${id}) was left in the set; delete it in App Store Connect.`) +
                ' Run it again to send the rest (without replace, so what was uploaded stays).',
            );
          }
          uploaded.push({ file: file.name, displayType: slot, ...(await waitForAsset(deps, 'app_screenshots_get_instance', id, 'Apple is still processing this image. Check again with screenshots_list.')) });
        }
      }
      return { app: app.name, ...place.label, locale, uploaded, removed };
    },
  }),
  defineTool({
    name: 'screenshots_list',
    description:
      'Show which screenshots a version has, per language and device slot. Uses the version open for editing, or the newest one. Can also show a custom product page or a treatment of a product page test.',
    effect: 'read',
    input: z.object({
      app: z.string().describe('Bundle ID, app name or numeric app ID'),
      ...placeInputs,
    }),
    handler: async (args, deps) => {
      const app = await findApp(deps, args.app);
      const place = await findPlace(deps, app, args, false);
      const locales = [];
      for (const loc of place.localizations) {
        const sets = [];
        for (const set of await many(deps, place.setsOperation, loc.id, 50)) {
          const shots = await screenshotsIn(deps, set.id);
          sets.push({
            displayType: String(set.attributes?.screenshotDisplayType ?? ''),
            count: shots.length,
            files: shots.map((s) => String(s.attributes?.fileName ?? s.id)),
            ...(shots.some((s) => s.attributes?.assetDeliveryState?.state === 'FAILED') ? { hasFailed: true } : {}),
          });
        }
        locales.push({ locale: String(loc.attributes?.locale ?? ''), sets });
      }
      return { app: app.name, ...place.label, state: place.state, locales };
    },
  }),
];
