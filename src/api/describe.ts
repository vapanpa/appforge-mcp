import { z } from 'zod';
import { effectOfOperation } from '../core/policy.js';
import { defineTool } from '../core/tool.js';
import { loadCatalog, type Catalog } from './catalog.js';
import { requireOperation } from './op.js';

/** Inlines $ref up to maxDepth; deeper or repeated refs become { see: name }. */
export function resolveSchema(catalog: Catalog, name: string, maxDepth = 6): unknown {
  const walk = (value: unknown, depth: number, trail: string[]): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v, depth, trail));
    if (!value || typeof value !== 'object') return value;
    const ref = (value as { $ref?: unknown }).$ref;
    if (typeof ref === 'string') {
      const refName = ref.split('/').pop()!;
      const target = catalog.schemas[refName];
      if (target === undefined || depth >= maxDepth || trail.includes(refName)) return { see: refName };
      return walk(target, depth + 1, [...trail, refName]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = walk(v, depth, trail);
    return out;
  };
  const root = catalog.schemas[name];
  return root === undefined ? { see: name } : walk(root, 0, [name]);
}

export const ascDescribeTool = defineTool({
  name: 'asc_describe',
  description:
    'Show one App Store Connect API operation in full: its path and query parameters with allowed values, its effect, and the shape of its request body. Use before asc_call.',
  effect: 'read',
  input: z.object({ operation: z.string().describe('An operation name from asc_search') }),
  handler: async ({ operation }) => {
    const op = requireOperation(operation);
    return {
      name: op.name,
      method: op.method,
      path: op.path,
      summary: op.summary,
      effect: effectOfOperation(op),
      params: op.params,
      ...(op.bodySchema ? { body: resolveSchema(loadCatalog(), op.bodySchema) } : {}),
    };
  },
});
