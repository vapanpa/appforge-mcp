import { AscHttpError, formatError } from '../src/core/errors.js';

test('formatError lists each Apple error and the request id', () => {
  const e = new AscHttpError({
    status: 409,
    method: 'PATCH',
    path: '/v1/apps/1',
    requestId: 'REQ1',
    errors: [{ code: 'STATE_ERROR', title: 'Not editable', detail: 'The version is live.' }],
  });
  expect(formatError(e)).toBe(
    'App Store Connect refused PATCH /v1/apps/1 (409): STATE_ERROR: Not editable. The version is live. [request REQ1]',
  );
});
test('formatError redacts', () => {
  expect(formatError(new Error('Bearer abcdefghijklmnopqrstuvwxyz'))).toBe('Bearer [REDACTED]');
});

test('a title that already ends with a full stop does not get a second one', () => {
  const err = new AscHttpError({ status: 500, method: 'GET', path: '/v1/salesReports', errors: [{ code: 'UNEXPECTED_ERROR', title: 'An unexpected error occurred.', detail: 'Try again later.' }] });
  expect(err.message).toContain('UNEXPECTED_ERROR: An unexpected error occurred. Try again later.');
  expect(err.message).not.toContain('..');
});

test('the reasons Apple attaches to a refused submission are spelled out', () => {
  const err = new AscHttpError({
    status: 409,
    method: 'POST',
    path: '/v1/reviewSubmissionItems',
    errors: [
      {
        code: 'STATE_ERROR.ENTITY_STATE_INVALID',
        title: 'appStoreVersions with id 1 is not in valid state.',
        detail: 'This resource cannot be reviewed, please check associated errors to see why.',
        meta: {
          associatedErrors: {
            '/v1/appStoreVersions/1': [
              { code: 'ENTITY_ERROR.ATTRIBUTE.REQUIRED', title: 'The provided entity is missing a required attribute', detail: "You must provide a value for the attribute 'whatsNew' with this request", source: { pointer: '/data/attributes/whatsNew' } },
              { code: 'STATE_ERROR', detail: 'App Privacy answers are missing.' },
            ],
          },
        },
      },
      { code: 'ENTITY_ERROR.ATTRIBUTE.INVALID', title: 'Bad value', detail: 'Too long.', source: { pointer: '/data/attributes/keywords' } },
      { code: 'PARAMETER_ERROR.INVALID', title: 'Bad parameter', detail: 'Unknown filter.', source: { parameter: 'filter[x]' } },
    ],
  });
  expect(err.message).toContain("Reasons: You must provide a value for the attribute 'whatsNew' with this request (whatsNew); App Privacy answers are missing.");
  expect(err.message).toContain('Too long. (keywords)');
  expect(err.message).toContain('Unknown filter. (filter[x])');
});
