import { redact, redactDeep } from '../src/core/redact.js';
import { SAMPLE_JWT, SAMPLE_PEM } from './helpers/samples.js';

test('strips PEM keys, JWTs and bearer tokens from strings', () => {
  expect(redact(SAMPLE_PEM)).toBe('[REDACTED PRIVATE KEY]');
  expect(redact('t=' + SAMPLE_JWT)).toBe('t=[REDACTED JWT]');
  expect(redact('Bearer abcdefghijklmnopqrstuvwxyz')).toBe('Bearer [REDACTED]');
});
test('redacts values by field name, including camelCase', () => {
  expect(
    redactDeep({
      demoAccountPassword: 'hunter2',
      privateKey: 'k',
      apiKey: 'k',
      token: 't',
      authorization: 'a',
      nested: [{ clientSecret: 's' }],
    }),
  ).toEqual({
    demoAccountPassword: '[REDACTED]',
    privateKey: '[REDACTED]',
    apiKey: '[REDACTED]',
    token: '[REDACTED]',
    authorization: '[REDACTED]',
    nested: [{ clientSecret: '[REDACTED]' }],
  });
});
test('leaves Apple asset tokens and signed upload URLs alone', () => {
  const v = {
    iconAssetToken: 'abc/def',
    assetToken: 'x',
    url: 'https://store.example/up?X-Amz-Signature=' + 'a'.repeat(64),
  };
  expect(redactDeep(v)).toEqual(v);
});
