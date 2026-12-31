import { z } from 'zod';
import { effectOfOperation } from '../core/policy.js';
import { defineTool } from '../core/tool.js';
import { callOperation, checkOperationArgs, listAll, requireOperation } from './op.js';

const input = z.object({
  operation: z.string().describe('An operation name from asc_search'),
  pathParams: z.record(z.string(), z.string()).optional().describe('Values for {placeholders} in the path, such as { "id": "123" }'),
  query: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
    .optional()
    .describe('Query parameters, named as Apple writes them, such as { "filter[platform]": ["IOS"], "limit": 5 }'),
  body: z.record(z.string(), z.unknown()).optional().describe('The request body, shaped as asc_describe shows'),
  pages: z.number().int().min(1).max(10).optional().describe('For lists: how many pages to follow. Default 1.'),
});

type CallArgs = z.infer<typeof input>;

function operationArgs(args: CallArgs) {
  return {
    ...(args.pathParams ? { pathParams: args.pathParams } : {}),
    ...(args.query ? { query: args.query } : {}),
    ...(args.body !== undefined ? { body: args.body } : {}),
  };
}

export const ascCallTool = defineTool({
  name: 'asc_call',
  description:
    'Run any App Store Connect API operation by name. Use asc_search to find the name and asc_describe for the parameters and body shape. Reads run at once. A few writes to things that are not live (review notes, age rating, screenshots on an unreleased version, test information) also run at once. Every other write, and every delete, previews first.',
  input,
  effect: (args) => effectOfOperation(requireOperation(args.operation)),
  preview: async (args) => {
    const op = requireOperation(args.operation);
    checkOperationArgs(op, operationArgs(args));
    return {
      method: op.method,
      path: op.path,
      summary: op.summary,
      pathParams: args.pathParams,
      query: args.query,
      body: args.body,
    };
  },
  handler: async (args, deps) => {
    const op = requireOperation(args.operation);
    const pages = args.pages ?? 1;
    if (op.method !== 'GET' || pages === 1) {
      return (await callOperation(deps, op.name, operationArgs(args))).body ?? { done: true };
    }
    return listAll(deps, op.name, operationArgs(args), pages);
  },
});
