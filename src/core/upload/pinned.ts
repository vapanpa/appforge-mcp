/**
 * Sends one upload part over https to addresses that were already checked.
 * The host name is never resolved again here: the connection can only go to
 * the pinned addresses, while TLS still verifies the certificate for the name.
 * Redirects are not followed and the response is capped.
 */
import { request } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { ResolvedAddress } from './validate.js';

export interface UploadPartRequest {
  url: URL;
  method: 'PUT' | 'POST';
  headers: Record<string, string>;
  body: Buffer;
  addresses: ResolvedAddress[];
  timeoutMs?: number;
  /** Extra trust roots. Used by tests; production relies on the system roots. */
  tls?: { ca?: string | Buffer };
}
export interface UploadPartResponse {
  status: number;
  etag?: string;
}
export type UploadTransport = (req: UploadPartRequest) => Promise<UploadPartResponse>;

const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export const pinnedUpload: UploadTransport = (req) =>
  new Promise((resolve, reject) => {
    if (req.addresses.length === 0) {
      reject(new Error('Refusing to upload: no checked address to connect to'));
      return;
    }
    const lookup = ((_host: string, options: unknown, callback: (...args: unknown[]) => void) => {
      const cb = typeof options === 'function' ? (options as typeof callback) : callback;
      const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
      if (all) cb(null, req.addresses.map((a) => ({ address: a.address, family: a.family })));
      else cb(null, req.addresses[0]!.address, req.addresses[0]!.family);
    }) as unknown as LookupFunction;

    const outgoing = request(
      {
        protocol: 'https:',
        host: req.url.hostname,
        servername: req.url.hostname,
        port: req.url.port ? Number(req.url.port) : 443,
        path: `${req.url.pathname}${req.url.search}`,
        method: req.method,
        headers: req.headers,
        lookup,
        agent: false,
        ...(req.tls?.ca ? { ca: req.tls.ca } : {}),
      },
      (res) => {
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            outgoing.destroy();
            reject(new Error('The upload server sent back more than 64 KB, so the upload was stopped.'));
          }
        });
        res.on('end', () => {
          const etag = res.headers.etag;
          resolve({ status: res.statusCode ?? 0, ...(typeof etag === 'string' ? { etag } : {}) });
        });
        res.on('error', reject);
      },
    );
    outgoing.setTimeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
      outgoing.destroy(new Error('The upload timed out.'));
    });
    outgoing.on('error', reject);
    outgoing.end(req.body);
  });
