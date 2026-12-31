import { z } from 'zod';
import { effectOfOperation, type Effect } from '../core/policy.js';
import { defineTool } from '../core/tool.js';
import { loadCatalog } from './catalog.js';

export interface FoundOperation {
  name: string;
  method: string;
  path: string;
  summary: string;
  effect: Effect;
}

export function searchOperations(q: {
  query: string;
  method?: string;
  effect?: Effect;
  limit?: number;
}): FoundOperation[] {
  const terms = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const hits: { op: FoundOperation; words: number }[] = [];
  for (const o of loadCatalog().operations) {
    if (q.method && o.method !== q.method) continue;
    const effect = effectOfOperation(o);
    if (q.effect && effect !== q.effect) continue;
    const path = o.path.toLowerCase();
    const haystack = `${o.name.replace(/_/g, ' ')} ${o.summary} ${o.tag} ${o.path}`.toLowerCase();
    const all = terms.every((t) => (t.startsWith('/') ? path.startsWith(t) : haystack.includes(t)));
    if (!all) continue;
    hits.push({
      op: { name: o.name, method: o.method, path: o.path, summary: o.summary, effect },
      words: o.name.split('_').length,
    });
  }
  hits.sort((a, b) => a.words - b.words || (a.op.name < b.op.name ? -1 : 1));
  return hits.slice(0, q.limit ?? 15).map((h) => h.op);
}

export const ascSearchTool = defineTool({
  name: 'asc_search',
  description:
    "Find App Store Connect API operations by words, resource name or path. Use this first for anything no named tool covers, then asc_describe, then asc_call. Each result has an effect: read runs at once, draft changes something not live, live needs a confirm. Example queries: 'beta groups create', 'customer reviews', '/v1/apps'.",
  effect: 'read',
  input: z.object({
    query: z.string().min(1).describe('Words to look for, or a path that starts with /'),
    method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']).optional(),
    effect: z.enum(['read', 'draft', 'live']).optional(),
    limit: z.number().int().min(1).max(50).optional().describe('Default 15'),
  }),
  handler: async (args) => {
    const operations = searchOperations({
      query: args.query,
      ...(args.method ? { method: args.method } : {}),
      ...(args.effect ? { effect: args.effect } : {}),
      ...(args.limit ? { limit: args.limit } : {}),
    });
    return { found: operations.length, operations };
  },
});
