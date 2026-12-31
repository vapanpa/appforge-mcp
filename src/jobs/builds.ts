import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { z } from 'zod';
import { callOperation } from '../api/op.js';
import { expandPath } from '../core/accounts.js';
import type { Deps } from '../core/deps.js';
import { defineTool, type Tool } from '../core/tool.js';
import { uploadFile } from '../core/upload/chunks.js';
import { findApp, relatedId, type Resource } from './lookup.js';

const platform = z.enum(['IOS', 'MAC_OS', 'TV_OS', 'VISION_OS']);

function run(command: string, args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout),
    );
    if (input) child.stdin?.end(input);
  });
}

/** Reads the version and build number out of an .ipa with the Mac's own unzip and plutil. */
export async function readIpaInfo(ipaPath: string): Promise<{ version: string; buildNumber: string } | undefined> {
  try {
    const entries = (await run('/usr/bin/unzip', ['-Z1', ipaPath])).toString('utf8').split('\n');
    const plist = entries.find((e) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(e));
    if (!plist) return undefined;
    const raw = await run('/usr/bin/unzip', ['-p', ipaPath, plist]);
    const json = JSON.parse((await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], raw)).toString('utf8'));
    const version = json.CFBundleShortVersionString;
    const buildNumber = json.CFBundleVersion;
    return typeof version === 'string' && typeof buildNumber === 'string' ? { version, buildNumber } : undefined;
  } catch {
    return undefined;
  }
}

const uploadInput = z.object({
  app: z.string().describe('Bundle ID, app name or numeric app ID'),
  ipaPath: z.string().describe('Path to the .ipa (or .pkg for a Mac app)'),
  version: z.string().optional().describe('Marketing version such as 1.2. Read from the .ipa when left out'),
  buildNumber: z.string().optional().describe('Build number such as 42. Read from the .ipa when left out'),
  platform: platform.optional().describe('Default IOS'),
});

async function describeUpload(deps: Deps, args: z.infer<typeof uploadInput>) {
  const path = expandPath(deps, args.ipaPath);
  const fileName = basename(path);
  const isPkg = /\.pkg$/i.test(fileName);
  if (!/\.ipa$/i.test(fileName) && !isPkg) throw new Error(`${fileName} is not an .ipa or .pkg file.`);
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new Error(`There is no file at ${path}.`);
  }
  let version = args.version;
  let buildNumber = args.buildNumber;
  if (!version || !buildNumber) {
    const info = isPkg ? undefined : await readIpaInfo(path);
    version ??= info?.version;
    buildNumber ??= info?.buildNumber;
  }
  if (!version || !buildNumber) {
    throw new Error(`I could not read the version and build number from ${fileName}. Pass version and buildNumber.`);
  }
  const app = await findApp(deps, args.app);
  return { path, fileName, isPkg, size, version, buildNumber, app, platform: args.platform ?? 'IOS' };
}

function complianceLabel(value: unknown): string {
  if (value === true) return 'answered: uses non-exempt encryption';
  if (value === false) return 'answered: no non-exempt encryption';
  return 'not answered';
}

export const buildTools: Tool[] = [
  defineTool({
    name: 'build_upload',
    description:
      'Upload a finished .ipa (or .pkg) to App Store Connect, where it appears as a new build after processing. Use build_status afterwards to watch processing.',
    effect: 'live',
    input: uploadInput,
    preview: async (args, deps) => {
      const u = await describeUpload(deps, args);
      return {
        uploads: u.fileName,
        sizeBytes: u.size,
        to: `${u.app.name} (${u.app.bundleId})`,
        version: u.version,
        buildNumber: u.buildNumber,
        platform: u.platform,
      };
    },
    handler: async (args, deps) => {
      const u = await describeUpload(deps, args);
      const created = await callOperation(deps, 'build_uploads_create_instance', {
        body: {
          data: {
            type: 'buildUploads',
            attributes: {
              cfBundleShortVersionString: u.version,
              cfBundleVersion: u.buildNumber,
              platform: u.platform,
            },
            relationships: { app: { data: { type: 'apps', id: u.app.id } } },
          },
        },
      });
      const buildUploadId = String(created.body.data.id);
      const file = await callOperation(deps, 'build_upload_files_create_instance', {
        body: {
          data: {
            type: 'buildUploadFiles',
            attributes: {
              assetType: 'ASSET',
              fileName: u.fileName,
              fileSize: u.size,
              uti: u.isPkg ? 'com.apple.pkg' : 'com.apple.ipa',
            },
            relationships: { buildUpload: { data: { type: 'buildUploads', id: buildUploadId } } },
          },
        },
      });
      const fileId = String(file.body.data.id);
      const sent = await uploadFile(deps, u.path, file.body.data.attributes?.uploadOperations ?? []);
      await callOperation(deps, 'build_upload_files_update_instance', {
        pathParams: { id: fileId },
        body: {
          data: {
            type: 'buildUploadFiles',
            id: fileId,
            attributes: { uploaded: true, sourceFileChecksums: { file: { hash: sent.md5, algorithm: 'MD5' } } },
          },
        },
      });
      const after = await callOperation(deps, 'build_uploads_get_instance', { pathParams: { id: buildUploadId } });
      const state = after.body.data?.attributes?.state ?? {};
      return {
        uploaded: u.fileName,
        parts: sent.parts,
        buildUploadId,
        state: String(state.state ?? 'unknown'),
        ...(Array.isArray(state.errors) && state.errors.length ? { errors: state.errors } : {}),
        next: 'Apple now processes the build, usually within 5 to 30 minutes. Use build_status with waitMinutes to watch.',
      };
    },
  }),
  defineTool({
    name: 'build_status',
    description:
      "Show an app's recent builds: version, build number, whether Apple has finished processing, and whether the export compliance question is answered. With waitMinutes it keeps checking until the newest build has finished processing.",
    effect: 'read',
    input: z.object({
      app: z.string().describe('Bundle ID, app name or numeric app ID'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 5'),
      waitMinutes: z.number().min(0).max(15).optional().describe('Keep checking for up to this long. Default 0'),
    }),
    handler: async (args, deps) => {
      const app = await findApp(deps, args.app);
      const deadline = deps.now() + (args.waitMinutes ?? 0) * 60_000;
      for (;;) {
        const { body } = await callOperation(deps, 'builds_get_collection', {
          query: {
            'filter[app]': app.id,
            sort: '-uploadedDate',
            limit: args.limit ?? 5,
            include: 'preReleaseVersion',
          },
        });
        const included: Resource[] = body.included ?? [];
        const builds = ((body.data ?? []) as Resource[]).map((b) => {
          const pre = included.find((i) => i.type === 'preReleaseVersions' && i.id === relatedId(b, 'preReleaseVersion'));
          return {
            id: b.id,
            ...(pre ? { version: String(pre.attributes?.version ?? '') } : {}),
            buildNumber: String(b.attributes?.version ?? ''),
            state: String(b.attributes?.processingState ?? ''),
            uploaded: String(b.attributes?.uploadedDate ?? ''),
            expired: b.attributes?.expired === true,
            exportCompliance: complianceLabel(b.attributes?.usesNonExemptEncryption),
          };
        });
        const waiting = builds[0]?.state === 'PROCESSING' || builds.length === 0;
        if (!waiting || deps.now() >= deadline || !args.waitMinutes) {
          return {
            app: app.name,
            builds,
            ...(builds.length === 0 ? { note: 'No builds yet. A new upload can take a few minutes to appear.' } : {}),
          };
        }
        await deps.sleep(30_000);
      }
    },
  }),
];
