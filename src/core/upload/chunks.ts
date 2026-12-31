/**
 * Uploads a local file by following the "upload operations" App Store Connect
 * returns for a new asset. Everything is checked before the first byte leaves:
 * the operations must cover the file exactly, and every address must pass the
 * checks in validate.ts. The App Store Connect token is never sent here.
 */
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import type { Deps } from '../deps.js';
import type { UploadPartRequest } from './pinned.js';
import { resolvePublic, validateUploadUrl, type ResolvedAddress } from './validate.js';

export interface UploadOperation {
  method?: string;
  url?: string;
  length?: number;
  offset?: number;
  requestHeaders?: { name?: string; value?: string }[];
}

const DROPPED_HEADERS = new Set([
  'host',
  'authorization',
  'proxy-authorization',
  'cookie',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'expect',
  'te',
  'trailer',
  'keep-alive',
]);
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const MAX_RETRIES = 3;
const COVERAGE_ERROR =
  'The upload instructions from Apple do not cover the file exactly, so nothing was sent.';

interface Part {
  url: URL;
  method: 'PUT' | 'POST';
  offset: number;
  length: number;
  headers: Record<string, string>;
}

function plan(operations: UploadOperation[], fileSize: number): Part[] {
  const sorted = [...operations].sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  let expected = 0;
  for (const op of sorted) {
    if (!Number.isInteger(op.offset) || !Number.isInteger(op.length) || (op.length ?? 0) <= 0) {
      throw new Error(COVERAGE_ERROR);
    }
    if (op.offset !== expected) throw new Error(COVERAGE_ERROR);
    expected += op.length!;
  }
  if (sorted.length === 0 || expected !== fileSize) throw new Error(COVERAGE_ERROR);

  return sorted.map((op) => {
    const method = (op.method ?? '').toUpperCase();
    if (method !== 'PUT' && method !== 'POST') {
      throw new Error(`Refusing to upload: the method is ${method || 'missing'}, not PUT or POST`);
    }
    const url = validateUploadUrl(op.url ?? '');
    const headers: Record<string, string> = {};
    for (const h of op.requestHeaders ?? []) {
      const name = (h.name ?? '').toLowerCase();
      if (!name || DROPPED_HEADERS.has(name) || /[\r\n]/.test(`${name}${h.value ?? ''}`)) continue;
      headers[name] = h.value ?? '';
    }
    headers['content-length'] = String(op.length);
    return { url, method, offset: op.offset!, length: op.length!, headers };
  });
}

function backoff(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 10_000);
}

export async function uploadFile(
  deps: Deps,
  filePath: string,
  operations: UploadOperation[],
): Promise<{ parts: number; bytes: number; md5: string }> {
  const before = await stat(filePath).catch(() => null);
  if (!before || !before.isFile()) throw new Error(`There is no file at ${filePath}.`);

  const parts = plan(operations, before.size);
  const addresses = new Map<string, ResolvedAddress[]>();
  for (const part of parts) {
    const host = part.url.hostname;
    if (!addresses.has(host)) addresses.set(host, await resolvePublic(host, deps.dnsLookup));
  }

  const md5 = createHash('md5');
  const handle = await open(filePath, 'r');
  try {
    for (const [index, part] of parts.entries()) {
      const body = Buffer.alloc(part.length);
      const { bytesRead } = await handle.read(body, 0, part.length, part.offset);
      if (bytesRead !== part.length) {
        throw new Error('The file changed while it was being uploaded. Start the upload again.');
      }
      md5.update(body);
      const request: UploadPartRequest = {
        url: part.url,
        method: part.method,
        headers: part.headers,
        body,
        addresses: addresses.get(part.url.hostname)!,
      };
      for (let attempt = 0; ; attempt++) {
        const { status } = await deps.uploadPart(request);
        if (status >= 200 && status < 300) break;
        if (RETRYABLE.has(status) && attempt < MAX_RETRIES) {
          await deps.sleep(backoff(attempt));
          continue;
        }
        throw new Error(`The upload of part ${index + 1} of ${parts.length} failed (${status}).`);
      }
    }
  } finally {
    await handle.close();
  }

  const after = await stat(filePath).catch(() => null);
  if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw new Error('The file changed while it was being uploaded. Start the upload again.');
  }
  return { parts: parts.length, bytes: before.size, md5: md5.digest('hex') };
}
