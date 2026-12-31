/**
 * asc_upload: sends a local file to any App Store Connect resource that takes
 * one. Apple uses the same three steps for all of them (reserve with the file
 * name and size, send the bytes where the reservation says, commit), so the
 * steps are read from the catalog instead of being written out per resource.
 */
import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { z } from 'zod';
import { expandPath } from '../core/accounts.js';
import type { Deps } from '../core/deps.js';
import { effectOfOperation } from '../core/policy.js';
import { defineTool } from '../core/tool.js';
import { uploadFile } from '../core/upload/chunks.js';
import { loadCatalog, type CatalogOperation } from './catalog.js';
import { callOperation, requireOperation } from './op.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface UploadPlan {
  create: CatalogOperation;
  commit: CatalogOperation;
  read?: CatalogOperation;
  remove?: CatalogOperation;
  /** The resource type the commit is sent as. */
  type: string;
  /** How the commit carries the file's MD5, if it does. */
  checksum: 'text' | 'object' | 'none';
  requiredRelationships: string[];
}

const BUILD_FILES = 'build_upload_files_create_instance';
const VERIFY_TRIES = 10;
/** States in which Apple has not finished with a file yet. */
const PENDING = ['AWAITING_UPLOAD', 'UPLOAD_COMPLETE'];

function dataOf(schemaName: string | undefined): Any {
  return schemaName ? (loadCatalog().schemas[schemaName] as Any)?.properties?.data : undefined;
}

function takesFile(op: CatalogOperation): boolean {
  const attributes = dataOf(op.bodySchema)?.properties?.attributes?.properties;
  return op.method === 'POST' && Boolean(attributes?.fileName && attributes?.fileSize);
}

/** Every create operation that reserves a file, apart from builds, which have build_upload. */
export function fileOperations(): string[] {
  return loadCatalog()
    .operations.filter((op) => takesFile(op) && op.name !== BUILD_FILES)
    .map((op) => op.name)
    .sort();
}

/** The reserve, commit, read and delete operations for one file-taking resource. */
export function uploadPlan(name: string): UploadPlan {
  if (name === BUILD_FILES) throw new Error('Builds have their own tool: use build_upload.');
  const create = requireOperation(name);
  const instance = (method: string) =>
    loadCatalog().operations.find((op) => op.method === method && op.path === `${create.path}/{id}`);
  const commit = instance('PATCH');
  const commitData = dataOf(commit?.bodySchema);
  if (!takesFile(create) || !commit || !commitData?.properties?.attributes?.properties?.uploaded) {
    throw new Error(
      `${name} does not take a file. asc_search with the words "create" and "images" or "screenshots" finds the operations that do.`,
    );
  }
  const commitAttributes = commitData.properties.attributes.properties;
  const createData = dataOf(create.bodySchema);
  const read = instance('GET');
  const remove = instance('DELETE');
  return {
    create,
    commit,
    ...(read ? { read } : {}),
    ...(remove ? { remove } : {}),
    type: String(commitData.properties.type?.enum?.[0] ?? createData.properties.type?.enum?.[0]),
    // The object form replaced the text form where both exist.
    checksum: commitAttributes.sourceFileChecksums ? 'object' : commitAttributes.sourceFileChecksum ? 'text' : 'none',
    requiredRelationships: (createData.required ?? []).includes('relationships')
      ? [...(createData.properties.relationships?.required ?? [])]
      : [],
  };
}

/** Reads a new asset until Apple has finished with it, or gives up and says it is still going. */
export async function waitForAsset(
  deps: Deps,
  readOperation: string,
  id: string,
  stillProcessing: string,
): Promise<{ state: string; problem?: string }> {
  let state = 'UPLOAD_COMPLETE';
  for (let i = 0; i < VERIFY_TRIES; i++) {
    const { body } = await callOperation(deps, readOperation, { pathParams: { id } });
    const attributes = body.data?.attributes ?? {};
    // Most resources carry a delivery state; a few (the asset library, purchase images) carry the state itself.
    const delivery = attributes.assetDeliveryState ?? (typeof attributes.state === 'string' ? attributes : {});
    state = String(delivery.state ?? state);
    if (state === 'FAILED') {
      const problem = (delivery.errors ?? [])
        .map((e: { code?: string; description?: string }) => [e.code, e.description].filter(Boolean).join(': '))
        .join('; ');
      return { state, ...(problem ? { problem } : {}) };
    }
    if (!PENDING.includes(state)) return { state };
    await deps.sleep(2000);
  }
  return { state, problem: stillProcessing };
}

const input = z.object({
  operation: z.string().describe('A create operation that takes a file, such as in_app_purchase_app_store_review_screenshots_create_instance'),
  file: z.string().describe('Path of the file to send'),
  body: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('The request body as asc_describe shows it, without fileName and fileSize: those are filled in from the file'),
});

type UploadArgs = z.infer<typeof input>;

function prepare(deps: Deps, args: UploadArgs) {
  const plan = uploadPlan(args.operation);
  const path = expandPath(deps, args.file);
  let size: number;
  try {
    const stats = statSync(path);
    if (!stats.isFile()) throw new Error('not a file');
    size = stats.size;
  } catch {
    throw new Error(`There is no file at ${path}.`);
  }
  const given = ((args.body ?? {}) as Any).data ?? {};
  const missing = plan.requiredRelationships.filter((r) => !given.relationships?.[r]);
  if (missing.length > 0) {
    throw new Error(`${plan.create.name} needs relationships: ${missing.join(', ')}. asc_describe shows the shape.`);
  }
  const fileName = basename(path);
  const body = {
    data: {
      ...given,
      type: given.type ?? dataOf(plan.create.bodySchema).properties.type?.enum?.[0],
      attributes: { ...(given.attributes ?? {}), fileName, fileSize: size },
    },
  };
  return { plan, path, fileName, size, body };
}

export const ascUploadTool = defineTool({
  name: 'asc_upload',
  description:
    'Send a file to anything in App Store Connect that takes one and has no tool of its own: review screenshots and images for in-app purchases and subscriptions, Game Center images, asset library images and videos, app previews, in-app event media, review attachments. Give the create operation (asc_search finds it, asc_describe shows its body) and the file. Reserves the upload, sends the bytes, commits and checks what Apple made of it. Screenshots for a listing have screenshots_upload, and builds have build_upload.',
  input,
  effect: (args) => effectOfOperation(requireOperation(args.operation)),
  preview: async (args, deps) => {
    const { plan, fileName, size, body } = prepare(deps, args);
    return { uploads: fileName, bytes: size, to: `${plan.create.method} ${plan.create.path}`, body };
  },
  handler: (args, deps) => sendFile(deps, args),
});

/** Reserves, sends, commits and checks one file. What asc_upload does, for tools that know the operation themselves. */
export async function sendFile(deps: Deps, args: UploadArgs): Promise<{ uploaded: string; bytes: number; type: string; id: string; state: string; problem?: string }> {
    const { plan, path, fileName, size, body } = prepare(deps, args);
    const created = await callOperation(deps, plan.create.name, { body });
    const id = String(created.body.data.id);
    try {
      const { md5 } = await uploadFile(deps, path, created.body.data.attributes?.uploadOperations ?? []);
      const checksum =
        plan.checksum === 'text'
          ? { sourceFileChecksum: md5 }
          : plan.checksum === 'object'
            ? { sourceFileChecksums: { file: { hash: md5, algorithm: 'MD5' } } }
            : {};
      await callOperation(deps, plan.commit.name, {
        pathParams: { id },
        body: { data: { type: plan.type, id, attributes: { uploaded: true, ...checksum } } },
      });
    } catch (err) {
      // Do not leave a reserved, empty file behind.
      const cleaned = plan.remove
        ? await callOperation(deps, plan.remove.name, { pathParams: { id } }).then(() => true, () => false)
        : false;
      throw new Error(
        `${fileName} was not uploaded: ${err instanceof Error ? err.message : String(err)} ` +
          (cleaned
            ? 'The unfinished upload was removed, so nothing was left behind.'
            : `An unfinished upload (${plan.type} ${id}) was left behind; remove it in App Store Connect.`),
      );
    }
    const outcome = plan.read
      ? await waitForAsset(deps, plan.read.name, id, 'Apple is still processing this file. Read it again in a minute.')
      : { state: 'UPLOAD_COMPLETE' };
    return { uploaded: fileName, bytes: size, type: plan.type, id, ...outcome };
}
