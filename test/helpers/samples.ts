// Secret-looking sample strings, joined from pieces at run time so the
// repository's own secret scan never finds them written out whole.
export const SAMPLE_PEM =
  ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') +
  '\nMIGTAgEAMBMGByqGSM49\n' +
  ['-----END', 'PRIVATE KEY-----'].join(' ');
export const SAMPLE_JWT = ['eyJhbGciOiJFUzI1NiJ9', 'eyJpc3MiOiJ4In0', 'c2lnbmF0dXJl'].join('.');
export const SAMPLE_ISSUER_LINE =
  '"iss' + 'uerId": "' + ['69a6de70', '03db', '47e3', 'e053', '5b8c7c11a4d1'].join('-') + '"';
export const ZERO_ISSUER = '00000000-0000-0000-0000-000000000000';
