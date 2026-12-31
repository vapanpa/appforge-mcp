import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { defaultDeps, type Deps } from './core/deps.js';
import { ConfirmStore } from './core/policy.js';
import type { ToolContext } from './core/tool.js';
import { ICON_INSTRUCTIONS } from './icons/tools.js';
import { allTools } from './tools.js';

export const INSTRUCTIONS = `appforge is a toolkit for the App Store: shipping, App Review, TestFlight, listings, reports and icons.

When the developer says an app is ready, or asks to submit it or get it to testers: call ship with the project folder and where it should go (app-store, testflight-private for friends and family by email, testflight-public for a public link). ship fills in everything it can from the project's appforge.json and from App Store Connect, then returns what it did, what needs the developer, and what Apple would reject. Call it again after each fix; when nothing is left it returns a preview and a confirm value for the one step that goes live.

Facts about the app (what it collects, AI services, sign-in, encryption, age rating) come from appforge.json, never from guesses. When a tool says facts are unconfirmed, show them to the developer and call profile_confirm only after they agree. When something is missing, ask the developer.

After a rejection or a question from Apple: review_status shows what is stuck; review_reply_prepare takes Apple's message and returns the facts and limits for a reply the developer can paste; review_resubmit sends the fix back. When Apple asks for a screen recording, the developer records it and review_attachment_add attaches it to the App Review information of the version. Replies and review notes are plain text, at most 4,000 characters: run text_check on anything to be pasted.

testflight_status shows builds, groups and public links. release_status shows where each version is.

In-app purchases, subscriptions and Game Center items that are ready go to App Review together with the version: ship and release_check list them. For a custom product page, a product page test, or items that were left out of a submission, use review_submit_items. screenshots_upload also takes a custom product page or a treatment of a product page test in place of a version.

For anything without a named tool: asc_search to find the operation, asc_describe to see its parameters and body, asc_call to run it. When the operation takes a file (a review screenshot for a purchase, a Game Center image, an asset library image), use asc_upload with the create operation and the file path.

Reads run at once. Changes to a live app, or anything that reaches other people, return a preview and a confirm value first: show the preview to the user and call again with confirm only after they agree.
Never ask the user to paste a private key or a password into the conversation. Keys are added by file path with accounts_add.`;

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function createServer(deps: Deps = defaultDeps()): Server {
  const server = new Server(
    { name: 'appforge', version: packageVersion() },
    { capabilities: { tools: {} }, instructions: `${INSTRUCTIONS}\n\n# Icons\n\n${ICON_INSTRUCTIONS}` },
  );
  const ctx: ToolContext = { deps, confirms: new ConfirmStore(deps.now) };
  const byName = new Map(allTools.map((t) => [t.name, t]));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allTools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as { type: 'object' },
      annotations: t.annotations,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = byName.get(request.params.name);
    if (!tool) {
      return {
        content: [{ type: 'text' as const, text: `There is no tool called ${request.params.name}.` }],
        isError: true,
      };
    }
    return { ...(await tool.run(request.params.arguments ?? {}, ctx)) };
  });

  return server;
}
