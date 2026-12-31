import { findSecrets } from '../scripts/lib/secret-scan.js';
import { SAMPLE_PEM, SAMPLE_JWT, SAMPLE_ISSUER_LINE, ZERO_ISSUER } from './helpers/samples.js';

test('flags a .p8 file by name', () => {
  expect(findSecrets([{ path: 'keys/AuthKey_ABC.p8', content: '' }])[0]?.rule).toBe('p8-file');
});
test('flags a PEM private key and reports its line', () => {
  expect(findSecrets([{ path: 'a.ts', content: 'x\n' + SAMPLE_PEM }])).toEqual([
    { path: 'a.ts', rule: 'pem-key', line: 2 },
  ]);
});
test('flags a JWT', () => {
  expect(findSecrets([{ path: 'a.md', content: SAMPLE_JWT }])[0]?.rule).toBe('jwt');
});
test('flags a UUID next to the word issuer, but not the all-zero test value', () => {
  expect(findSecrets([{ path: 'a.json', content: SAMPLE_ISSUER_LINE }])[0]?.rule).toBe('issuer-id');
  expect(findSecrets([{ path: 'a.json', content: `"issuerId": "${ZERO_ISSUER}"` }])).toEqual([]);
});
test('ignores a UUID that is not near the word issuer', () => {
  expect(
    findSecrets([{ path: 'a.json', content: SAMPLE_ISSUER_LINE.replace(/^"\w+"/, '"id"') }]),
  ).toEqual([]);
});
