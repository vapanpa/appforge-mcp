import { findOperation, loadCatalog } from '../src/api/catalog.js';
import { DRAFT_OPERATIONS } from '../src/core/policy.js';

test('the generated catalog covers the whole API', () => {
  const c = loadCatalog();
  expect(c.specVersion).toBe('4.5.1');
  expect(c.operations.length).toBe(1303);
  expect(new Set(c.operations.map((o) => o.name)).size).toBe(1303);
  expect(c.operations.every((o) => o.summary.length > 0)).toBe(true);
});
test('every draft operation exists and is a write', () => {
  for (const name of DRAFT_OPERATIONS) expect(['POST', 'PATCH']).toContain(findOperation(name)?.method);
});
test('every request body schema is present', () => {
  const c = loadCatalog();
  for (const o of c.operations) if (o.bodySchema) expect(c.schemas[o.bodySchema]).toBeDefined();
});
