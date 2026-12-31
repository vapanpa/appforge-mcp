import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pinnedUpload } from '../src/core/upload/pinned.js';
import { tempDir } from './helpers/deps.js';

// A throwaway certificate for a name that exists in no DNS. If the upload
// reaches the local server, the connection can only have used the pinned address.
let cert: Buffer | undefined;
let key: Buffer | undefined;
try {
  const dir = tempDir();
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'),
      '-days', '1', '-subj', '/CN=upload.example.test', '-addext', 'subjectAltName=DNS:upload.example.test'],
    { stdio: 'ignore' },
  );
  cert = readFileSync(join(dir, 'c.pem'));
  key = readFileSync(join(dir, 'k.pem'));
} catch {
  cert = undefined;
}

let server: Server;
let port: number;
let seen: { method?: string; url?: string; host?: string; body: string; auth?: string }[];
let respond: (res: import('node:http').ServerResponse) => void;

beforeEach(async () => {
  if (!cert) return;
  seen = [];
  respond = (res) => res.writeHead(200, { etag: '"abc"' }).end('ok');
  server = createServer({ cert, key }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, body: Buffer.concat(chunks).toString(), auth: req.headers.authorization });
      respond(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  if (cert) await new Promise((r) => server.close(r));
});

const request = (body = 'hello') => ({
  url: new URL(`https://upload.example.test:${port}/part?x=1`),
  method: 'PUT' as const,
  headers: { 'content-type': 'image/png' },
  body: Buffer.from(body),
  addresses: [{ address: '127.0.0.1', family: 4 as const }],
  tls: { ca: cert! },
});

test.skipIf(!cert)('connects to the pinned address and sends the bytes', async () => {
  const res = await pinnedUpload(request());
  expect(res).toEqual({ status: 200, etag: '"abc"' });
  expect(seen).toEqual([{ method: 'PUT', url: '/part?x=1', host: `upload.example.test:${port}`, body: 'hello', auth: undefined }]);
});
test.skipIf(!cert)('does not follow a redirect', async () => {
  respond = (res) => res.writeHead(302, { location: 'https://elsewhere.example/' }).end();
  expect((await pinnedUpload(request())).status).toBe(302);
  expect(seen.length).toBe(1);
});
test.skipIf(!cert)('gives up on an oversized response', async () => {
  respond = (res) => res.writeHead(200).end('x'.repeat(200_000));
  await expect(pinnedUpload(request())).rejects.toThrow('The upload server sent back more than 64 KB');
});
test.skipIf(!cert)('rejects a certificate for the wrong name', async () => {
  const req = { ...request(), url: new URL(`https://other.example.test:${port}/part`) };
  await expect(pinnedUpload(req)).rejects.toThrow();
  expect(seen.length).toBe(0);
});
