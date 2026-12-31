import { isPublicAddress, resolvePublic, validateUploadUrl } from '../src/core/upload/validate.js';

const REFUSED = 'Refusing to upload: ';

test('accepts an ordinary https upload address', () => {
  const url = validateUploadUrl('https://store-032.blobstore.apple.com/itmspod11/abc?uploadId=1&partNumber=2');
  expect(url.hostname).toBe('store-032.blobstore.apple.com');
});
test.each([
  ['http://store.apple.com/x', 'the address is not https'],
  ['https://store.apple.com:8443/x', 'the address uses a port other than 443'],
  ['https://user:pw@store.apple.com/x', 'the address contains a username or password'],
  ['https://17.0.0.1/x', 'the host is an IP address, not a name'],
  ['https://[2001:db8::1]/x', 'the host is an IP address, not a name'],
  ['https://localhost/x', 'the host is a local name'],
  ['https://api.localhost/x', 'the host is a local name'],
  ['https://printer.local/x', 'the host is a local name'],
  ['https://intranet/x', 'the host is a local name'],
  ['https://store.apple.com/x#frag', 'the address has a fragment'],
  ['not a url', 'the address is not a valid URL'],
  ['https://store.apple.com/' + 'a'.repeat(33_000), 'the address is too long'],
])('refuses %s', (raw, reason) => {
  expect(() => validateUploadUrl(raw)).toThrow(REFUSED + reason);
});
test.each([
  ['17.253.144.10', 4, true],
  ['8.8.8.8', 4, true],
  ['10.1.2.3', 4, false],
  ['172.16.0.1', 4, false],
  ['172.31.255.255', 4, false],
  ['172.32.0.1', 4, true],
  ['192.168.1.1', 4, false],
  ['127.0.0.1', 4, false],
  ['169.254.169.254', 4, false],
  ['100.64.0.1', 4, false],
  ['0.0.0.0', 4, false],
  ['224.0.0.1', 4, false],
  ['255.255.255.255', 4, false],
  ['192.0.2.1', 4, false],
  ['198.18.0.1', 4, false],
  ['2620:149:af0::10', 6, true],
  ['::1', 6, false],
  ['::', 6, false],
  ['fe80::1', 6, false],
  ['fc00::1', 6, false],
  ['fd12:3456::1', 6, false],
  ['ff02::1', 6, false],
  ['::ffff:10.0.0.1', 6, false],
  ['::ffff:8.8.8.8', 6, false],
  ['2001:db8::1', 6, false],
  ['64:ff9b::a00:1', 6, false],
] as const)('isPublicAddress(%s) is %s', (address, family, expected) => {
  expect(isPublicAddress(address, family)).toBe(expected);
});
test('resolvePublic returns the addresses when all are public', async () => {
  const lookup = async () => [{ address: '17.253.144.10', family: 4 as const }, { address: '2620:149:af0::10', family: 6 as const }];
  expect(await resolvePublic('store.apple.com', lookup)).toEqual([
    { address: '17.253.144.10', family: 4 },
    { address: '2620:149:af0::10', family: 6 },
  ]);
});
test('resolvePublic refuses when any address is private, or there are none', async () => {
  await expect(
    resolvePublic('store.apple.com', async () => [{ address: '17.253.144.10', family: 4 }, { address: '10.0.0.5', family: 4 }]),
  ).rejects.toThrow(REFUSED + 'store.apple.com resolves to a private or local address');
  await expect(resolvePublic('store.apple.com', async () => [])).rejects.toThrow(
    REFUSED + 'store.apple.com did not resolve to any address',
  );
});
