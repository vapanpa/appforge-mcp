import { z } from 'zod';
import { callOperation } from '../api/op.js';
import {
  addAccount,
  listAccounts,
  publicAccount,
  removeAccount,
  resolveAccount,
  useAccount,
} from '../core/accounts.js';
import type { Deps } from '../core/deps.js';
import { AscHttpError } from '../core/errors.js';
import { clearTokens } from '../core/jwt.js';
import { defineTool, type Tool } from '../core/tool.js';

const AREAS = {
  apps: 'apps_get_collection',
  testflight: 'beta_groups_get_collection',
  users: 'users_get_collection',
  provisioning: 'bundle_ids_get_collection',
} as const;

async function probe(deps: Deps, operation: string, keyWorks: boolean): Promise<string> {
  try {
    await callOperation(deps, operation, { query: { limit: 1 } });
    return 'ok';
  } catch (err) {
    if (err instanceof AscHttpError) {
      // Apple answers 401 both for a bad key and for a good key asking for an area it may not use
      // (an individual key and provisioning). Once one area has answered, it is the second.
      if (err.status === 401) {
        if (!keyWorks) throw err;
        return 'not allowed for this key';
      }
      return err.status === 403 ? 'not allowed' : `error ${err.status}`;
    }
    throw err;
  }
}

export const accountTools: Tool[] = [
  defineTool({
    name: 'accounts_list',
    description:
      'List the App Store Connect accounts (API keys) this server knows, and which one is in use. Key IDs are shown as their last 4 characters only.',
    effect: 'read',
    input: z.object({}),
    handler: async (_args, deps) => listAccounts(deps),
  }),
  defineTool({
    name: 'accounts_add',
    description:
      'Register an App Store Connect API key by the path to its .p8 file. Never ask the user to paste the key itself. Leave issuerId out for an individual key; a team key needs it (it is shown above the key list in App Store Connect). Pass moveKey: true to move the file into the private keys folder (~/.config/appforge/keys), which is the safest place for it.',
    effect: 'local',
    input: z.object({
      name: z.string().describe('A short name for this account, such as "main"'),
      keyId: z.string().describe('The key ID shown next to the key in App Store Connect (capital letters and digits). It is also in the file name: AuthKey_<key ID>.p8 or ApiKey_<key ID>.p8'),
      issuerId: z.string().optional().describe('Team keys only'),
      keyPath: z.string().describe('Path to the .p8 file; ~ is understood'),
      vendorNumber: z.string().optional().describe('Needed only for sales and finance reports'),
      moveKey: z.boolean().optional(),
    }),
    handler: async (args, deps) => {
      const account = addAccount(deps, {
        name: args.name,
        keyId: args.keyId,
        keyPath: args.keyPath,
        ...(args.issuerId ? { issuerId: args.issuerId } : {}),
        ...(args.vendorNumber ? { vendorNumber: args.vendorNumber } : {}),
        ...(args.moveKey ? { moveKey: true } : {}),
      });
      clearTokens();
      return { added: account, next: 'Run auth_status to check that Apple accepts the key.' };
    },
  }),
  defineTool({
    name: 'accounts_use',
    description: 'Switch to another registered account.',
    effect: 'local',
    input: z.object({ name: z.string() }),
    handler: async ({ name }, deps) => {
      const account = useAccount(deps, name);
      clearTokens();
      return { using: account };
    },
  }),
  defineTool({
    name: 'accounts_remove',
    description: 'Forget a registered account. The key file itself is left on disk.',
    effect: 'local',
    confirmFirst: true,
    input: z.object({ name: z.string() }),
    preview: async ({ name }) => ({ removes: name, keyFile: 'kept on disk' }),
    handler: async ({ name }, deps) => {
      removeAccount(deps, name);
      clearTokens();
      return { removed: name };
    },
  }),
  defineTool({
    name: 'auth_status',
    description:
      'Check that Apple accepts the current key, and which parts of App Store Connect it can reach (apps, TestFlight, users, provisioning). Makes four small read-only requests.',
    effect: 'read',
    input: z.object({}),
    handler: async (_args, deps) => {
      const account = resolveAccount(deps);
      const areas: Record<string, string> = {};
      for (const [area, operation] of Object.entries(AREAS)) {
        areas[area] = await probe(deps, operation, Object.values(areas).includes('ok'));
      }
      return { account: publicAccount(deps, account), areas };
    },
  }),
];
