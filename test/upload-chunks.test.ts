import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { uploadFile, type UploadOperation } from '../src/core/upload/chunks.js';
import type { UploadPartRequest } from '../src/core/upload/pinned.js';
import { tempDir, testDeps } from './helpers/deps.js';

const PUBLIC = [{ address: '17.253.144.10', family: 4 as const }];
const content = Buffer.from('0123456789abcdefghij'); // 20 bytes
let file: string;
let sent: UploadPartRequest[];
let statuses: number[];

const deps = (lookup = async () => PUBLIC) =>
  testDeps({
    dnsLookup: lookup,
    uploadPart: async (req) => {
      sent.push(req);
      return { status: statuses.shift() ?? 200 };
    },
  });
const op = (offset: number, length: number, extra: Partial<UploadOperation> = {}): UploadOperation => ({
  method: 'PUT',
  url: `https://store.apple.com/up?part=${offset}`,
  offset,
  length,
  requestHeaders: [{ name: 'Content-Type', value: 'image/png' }],
  ...extra,
});

beforeEach(() => {
  file = join(tempDir(), 'shot.png');
  writeFileSync(file, content);
  sent = [];
  statuses = [];
});

test('sends each part with the right bytes and headers, and returns the md5', async () => {
  const result = await uploadFile(deps(), file, [op(0, 12), op(12, 8)]);
  expect(result).toEqual({ parts: 2, bytes: 20, md5: createHash('md5').update(content).digest('hex') });
  expect(sent.map((s) => s.body.toString())).toEqual(['0123456789ab', 'cdefghij']);
  expect(sent[0]!.headers).toEqual({ 'content-type': 'image/png', 'content-length': '12' });
  expect(sent[0]!.addresses).toEqual(PUBLIC);
});
test('drops headers that could redirect or authorise the request', async () => {
  await uploadFile(deps(), file, [
    op(0, 20, {
      requestHeaders: [
        { name: 'Host', value: 'evil.example' },
        { name: 'Authorization', value: 'Bearer x' },
        { name: 'Content-Length', value: '1' },
        { name: 'Transfer-Encoding', value: 'chunked' },
        { name: 'Connection', value: 'keep-alive' },
        { name: 'x-amz-meta', value: 'ok' },
      ],
    }),
  ]);
  expect(sent[0]!.headers).toEqual({ 'x-amz-meta': 'ok', 'content-length': '20' });
});
test('refuses operations that do not cover the file exactly, before sending anything', async () => {
  for (const ops of [[op(0, 12)], [op(0, 12), op(10, 10)], [op(0, 12), op(13, 7)], [op(0, 25)], []]) {
    await expect(uploadFile(deps(), file, ops)).rejects.toThrow(
      'The upload instructions from Apple do not cover the file exactly, so nothing was sent.',
    );
  }
  expect(sent.length).toBe(0);
});
test('refuses a bad address or a private host before sending anything', async () => {
  await expect(uploadFile(deps(), file, [op(0, 20, { url: 'http://store.apple.com/up' })])).rejects.toThrow(
    'Refusing to upload: the address is not https',
  );
  await expect(
    uploadFile(deps(async () => [{ address: '10.0.0.5', family: 4 }]), file, [op(0, 20)]),
  ).rejects.toThrow('Refusing to upload: store.apple.com resolves to a private or local address');
  await expect(uploadFile(deps(), file, [op(0, 20, { method: 'DELETE' })])).rejects.toThrow(
    'Refusing to upload: the method is DELETE, not PUT or POST',
  );
  expect(sent.length).toBe(0);
});
test('checks every operation before sending the first part', async () => {
  await expect(
    uploadFile(deps(), file, [op(0, 12), op(12, 8, { url: 'https://localhost/up' })]),
  ).rejects.toThrow('Refusing to upload: the host is a local name');
  expect(sent.length).toBe(0);
});
test('resolves each host once', async () => {
  let lookups = 0;
  await uploadFile(deps(async () => { lookups++; return PUBLIC; }), file, [op(0, 12), op(12, 8)]);
  expect(lookups).toBe(1);
});
test('retries a busy server, and stops at once on a refusal', async () => {
  statuses = [503, 200];
  await uploadFile(deps(), file, [op(0, 20)]);
  expect(sent.length).toBe(2);
  sent = [];
  statuses = [403];
  await expect(uploadFile(deps(), file, [op(0, 20)])).rejects.toThrow('The upload of part 1 of 1 failed (403).');
  expect(sent.length).toBe(1);
});
test('a redirect counts as a failure', async () => {
  statuses = [302];
  await expect(uploadFile(deps(), file, [op(0, 20)])).rejects.toThrow('The upload of part 1 of 1 failed (302).');
});
test('a missing file is reported plainly', async () => {
  await expect(uploadFile(deps(), join(tempDir(), 'nope.png'), [op(0, 20)])).rejects.toThrow('There is no file at');
});
