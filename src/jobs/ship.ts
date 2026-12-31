import { z } from 'zod';
import { expandPath } from '../core/accounts.js';
import { defineTool, type Tool, type ToolContext } from '../core/tool.js';
import { loadProfile, profileExists } from '../profile/load.js';
import { buildTools, readIpaInfo } from './builds.js';
import { findApp, recentBuilds, sameVersion } from './lookup.js';
import { initProfile } from './profile.js';
import { fixOptions, openSubmissions, projectDirInput, reportOf, stripUndefined } from './release.js';
import { reviewTools } from './review.js';
import { runRelease, submitPreview } from './release-core.js';

export const CONFIRM_INSTRUCTION =
  'Nothing live has happened yet. Show this preview to the user. Only after they agree, call the named tool with exactly these arguments plus this confirm value.';

export const testerInput = z.object({
  email: z.email(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
});

const shipInput = z.object({
  projectDir: projectDirInput,
  to: z.enum(['app-store', 'testflight-private', 'testflight-public']).describe('app-store: submit for review. testflight-private: friends and family by email. testflight-public: a public link'),
  ...fixOptions,
  privacyUpdated: z.boolean().optional().describe('The developer has entered the App Privacy answers in App Store Connect'),
  ipaPath: z.string().optional().describe('An .ipa to offer for upload when App Store Connect has no usable build'),
  testers: z.array(testerInput).optional().describe('testflight-private: people to invite. Remembered on this computer, so only needed the first time or to add someone'),
  publicLinkLimit: z.number().int().min(1).max(10000).optional().describe('testflight-public: the most testers who may join through the link'),
});
export type ShipArgs = z.infer<typeof shipInput>;

/** Asks another tool for its preview and confirm, to hand over as the one step that goes live. */
async function offer(tools: Tool[], name: string, toolArgs: Record<string, unknown>, ctx: ToolContext) {
  const result = await tools.find((t) => t.name === name)!.run(toolArgs, ctx);
  const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
  if (result.isError) return { problem: text };
  const parsed = JSON.parse(text) as { preview: unknown; confirm: string; expiresAt: string };
  return { tool: name, arguments: toolArgs, preview: parsed.preview, confirm: parsed.confirm, expiresAt: parsed.expiresAt, instruction: CONFIRM_INSTRUCTION };
}

/** Offers the upload of an .ipa. */
export const offerUpload = (args: ShipArgs, bundleId: string, ctx: ToolContext) => offer(buildTools, 'build_upload', { app: bundleId, ipaPath: args.ipaPath! }, ctx);

export type ShipHandler = (args: ShipArgs, dir: string, ctx: ToolContext, done: string[]) => Promise<Record<string, unknown>>;
const destinations: Partial<Record<ShipArgs['to'], ShipHandler>> = {};
/** Lets another module add a destination (TestFlight lives in its own file). */
export function registerDestination(to: ShipArgs['to'], handler: ShipHandler): void {
  destinations[to] = handler;
}

registerDestination('app-store', async (args, dir, ctx, done) => {
  const { projectDir: _dir, to: _to, ipaPath: _ipa, testers: _testers, publicLinkLimit: _limit, ...opts } = args;
  const report = await runRelease(ctx.deps, dir, { apply: true, ...stripUndefined(opts) });
  done.push(...report.done);
  const out: Record<string, unknown> = {
    ...reportOf(report),
    to: 'app-store',
    done,
    needsYou: report.needsYou,
    blocked: report.blocked,
    notes: report.notes,
  };
  const holding = report.needsYou.filter((need) => need.holdsSubmit);
  if (!report.state.build && args.ipaPath) {
    out.upload = await offerUpload(args, report.state.profile.bundleId, ctx);
    out.next = 'There is no build in App Store Connect. Show the upload preview to the user; after the upload and processing (build_status with waitMinutes), call ship again.';
  } else if (report.ready && (await openSubmissions(ctx.deps, report.state.app.id, ['UNRESOLVED_ISSUES'])).length > 0) {
    // A rejected submission is still open: the fixed version goes back through it, not through a new one.
    out.resubmit = await offer(reviewTools, 'review_resubmit', { projectDir: args.projectDir }, ctx);
    out.next =
      'This version was rejected and is ready to go back. If App Review asked a question, the developer replies in App Store Connect first (review_reply_prepare gives the facts). Then show the resubmit preview to the user; when they agree, call review_resubmit with those arguments and the confirm value.';
  } else if (report.ready) {
    const submitArgs = { projectDir: args.projectDir, ...(args.version ? { version: args.version } : {}) };
    const preview = submitPreview(report);
    const issued = ctx.confirms.issue('release_submit', submitArgs, preview);
    out.submit = { tool: 'release_submit', arguments: submitArgs, preview, ...issued, instruction: CONFIRM_INSTRUCTION };
    out.next = 'Everything is ready. Show the submit preview to the user; when they agree, call release_submit with those arguments and the confirm value.';
  } else if (report.blocked.length > 0) {
    out.next = 'Deal with what is blocked, then call ship again.';
  } else if (holding.some((need) => 'sheet' in need) && holding.length === 1) {
    out.next = 'Give the developer the App Privacy sheet to enter in App Store Connect, then call ship again with privacyUpdated: true.';
  } else {
    out.next = 'Go through "needsYou" with the developer (ask; do not guess facts), then call ship again.';
  }
  return out;
});

export const shipTools: Tool[] = [
  defineTool({
    name: 'ship',
    description:
      "The one call for when an app build is done. Give it the project folder and where it should go: the App Store, friends and family on TestFlight, or a public TestFlight link. It reads the app's profile (drafting one if there is none), finds the newest build, fills in everything it can in App Store Connect from the profile, and returns three lists: done (what it filled in), needsYou (facts or decisions only the developer has), and blocked (things Apple would refuse). When nothing holds it back it also returns the preview and confirm for the one live step. It never overwrites a value in App Store Connect that differs from the profile, and never submits by itself.",
    effect: 'draft',
    input: shipInput,
    handler: async (args, deps, ctx) => {
      const dir = expandPath(deps, args.projectDir);
      const done: string[] = [];
      if (!profileExists(dir)) {
        const init = await initProfile(deps, dir);
        done.push(`Drafted the profile at ${init.wrote} from the project${init.appStoreConnect === 'checked' ? ' and App Store Connect' : ''}`);
      }
      const profile = loadProfile(dir);
      const handler = destinations[args.to];
      if (!handler) throw new Error(`ship cannot send to ${args.to} yet.`);
      // An .ipa that App Store Connect does not have yet goes up first; otherwise an older build would be prepared.
      const ipa = args.ipaPath ? await readIpaInfo(expandPath(deps, args.ipaPath)) : undefined;
      if (ipa) {
        const app = await findApp(deps, profile.bundleId);
        const there = (await recentBuilds(deps, app.id, { limit: 30 })).some((b) => b.buildNumber === ipa.buildNumber && sameVersion(b.version, ipa.version));
        if (!there) {
          return {
            app: `${app.name} (${app.bundleId})`,
            to: args.to,
            done,
            needsYou: [],
            blocked: [],
            notes: [],
            upload: await offerUpload(args, profile.bundleId, ctx),
            next: `The .ipa is build ${ipa.buildNumber} (${ipa.version}), which App Store Connect does not have yet. Show the upload preview to the user; after the upload and processing (build_status with waitMinutes), call ship again.`,
          };
        }
      }
      return handler(args, dir, ctx, done);
    },
  }),
];
