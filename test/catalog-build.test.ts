import { buildCatalog, toSnakeCase } from '../src/api/catalog-build.js';

const spec = {
  info: { version: '9.9' },
  paths: {
    '/v1/apps': {
      get: {
        operationId: 'apps_getCollection',
        tags: ['Apps'],
        parameters: [
          {
            name: 'filter[platform]',
            in: 'query',
            schema: { type: 'array', items: { type: 'string', enum: ['IOS', 'MAC_OS'] } },
            description: 'filter by platform',
          },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
        ],
      },
    },
    '/v1/apps/{id}/builds': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { operationId: 'apps_builds_getToManyRelated', tags: ['Apps'] },
    },
    '/v1/appStoreVersions': {
      post: {
        operationId: 'appStoreVersions_createInstance',
        tags: ['AppStoreVersions'],
        requestBody: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/AppStoreVersionCreateRequest' },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      AppStoreVersionCreateRequest: {
        type: 'object',
        properties: { data: { $ref: '#/components/schemas/Inner' } },
      },
      Inner: { type: 'object' },
      OnlyInResponses: { type: 'object' },
    },
  },
};

test('builds operations with names, summaries, inherited path parameters and body schemas', () => {
  const c = buildCatalog(spec);
  expect(c.specVersion).toBe('9.9');
  expect(c.operations.map((o) => [o.name, o.method, o.summary])).toEqual([
    // sorted by path: "/v1/appStoreVersions" comes before "/v1/apps"
    ['app_store_versions_create_instance', 'POST', 'Create one of app store versions'],
    ['apps_get_collection', 'GET', 'List apps'],
    ['apps_builds_get_to_many_related', 'GET', 'List the builds of one of apps'],
  ]);
  expect(c.operations[1]!.params[0]).toEqual({
    name: 'filter[platform]',
    in: 'query',
    required: false,
    type: 'array',
    enum: ['IOS', 'MAC_OS'],
    description: 'filter by platform',
  });
  expect(c.operations[2]!.params).toEqual([{ name: 'id', in: 'path', required: true, type: 'string' }]);
  expect(c.operations[0]!.bodySchema).toBe('AppStoreVersionCreateRequest');
});
test('keeps only the schemas that request bodies reach', () => {
  expect(Object.keys(buildCatalog(spec).schemas).sort()).toEqual(['AppStoreVersionCreateRequest', 'Inner']);
});
test('toSnakeCase matches source 1', () => {
  expect(toSnakeCase('users_getInvitedUserInformation')).toBe('users_get_invited_user_information');
  expect(toSnakeCase('appStoreVersions_createInstance')).toBe('app_store_versions_create_instance');
});
test('an unusual operation id falls back to the method and path', () => {
  const odd = { info: { version: '1' }, paths: { '/v1/x': { get: { operationId: 'x_doSomething', tags: ['X'] } } } };
  expect(buildCatalog(odd).operations[0]!.summary).toBe('GET /v1/x');
});
