/**
 * defineTool: one place for argument checking, the safety policy and output
 * shaping, so no tool can skip them.
 */
import { z } from 'zod';
import type { Deps } from './deps.js';
import { formatError } from './errors.js';
import { ConfirmError, isReadOnly, previewHash, type ConfirmStore, type Effect } from './policy.js';
import { redactDeep } from './redact.js';

export const MAX_RESULT_CHARS = 100_000;

export interface ToolContext {
  deps: Deps;
  confirms: ConfirmStore;
}

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

/** Ready-made content (for example an image) that should be returned as it is. */
export class RawResult {
  constructor(readonly result: ToolResult) {}
}
export function rawResult(result: { content: ToolContent[]; isError?: boolean }): RawResult {
  return new RawResult(result);
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
  run(rawArgs: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export interface ToolDef<S extends z.ZodObject> {
  name: string;
  description: string;
  input: S;
  effect: Effect | ((args: z.infer<S>, deps: Deps) => Effect | Promise<Effect>);
  /** Preview and confirm even though nothing in App Store Connect changes (for example a local delete). */
  confirmFirst?: boolean;
  /** What a live call will do, in plain data. Required when the effect can be live. */
  preview?: (args: z.infer<S>, deps: Deps, ctx: ToolContext) => Promise<unknown>;
  handler: (args: z.infer<S>, deps: Deps, ctx: ToolContext) => Promise<unknown>;
}

const LIVE_NOTE =
  ' Changes something live or reaches other people, so it previews first and needs a confirm.';
const CONFIRM_FIRST_NOTE = ' Previews first and needs a confirm.';
const CONFIRM_INSTRUCTION =
  'Nothing has changed yet. Show this preview to the user. Only after they agree, call again with the same arguments plus this confirm value.';
const CHANGED_NOTE =
  'What this would do has changed since the preview, so nothing was done. Show the new preview to the user and confirm again.';

const CUT_NOTE =
  'Result cut at 100,000 characters. Ask for less: use fields[...] to pick attributes, a smaller limit, or a filter.';

function ok(value: unknown): ToolResult {
  if (value instanceof RawResult) {
    return {
      content: value.result.content.map((c) =>
        c.type === 'text' ? { type: 'text', text: formatError(c.text) } : c,
      ),
      ...(value.result.isError ? { isError: true } : {}),
    };
  }
  let text = typeof value === 'string' ? formatError(value) : JSON.stringify(redactDeep(value), null, 2);
  if (text === undefined) text = 'null';
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}\n\n${CUT_NOTE}`;
  return { content: [{ type: 'text', text }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

export function defineTool<S extends z.ZodObject>(def: ToolDef<S>): Tool {
  const canBeLive = def.effect === 'live' || typeof def.effect === 'function' || def.confirmFirst === true;
  if (canBeLive && !def.preview) {
    throw new Error(`${def.name} can be live, so it needs a preview`);
  }
  const schema = (
    canBeLive
      ? def.input.extend({
          confirm: z
            .string()
            .optional()
            .describe('The confirm value from the preview. Leave out on the first call.'),
        })
      : def.input
  ).strict();
  const { $schema: _schema, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;

  return {
    name: def.name,
    description: !canBeLive ? def.description : def.description + (def.confirmFirst ? CONFIRM_FIRST_NOTE : LIVE_NOTE),
    inputSchema,
    annotations: {
      readOnlyHint: def.effect === 'read',
      destructiveHint: canBeLive && !def.confirmFirst,
    },
    async run(rawArgs, ctx) {
      const parsed = schema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return fail(`Those arguments are not right:\n${z.prettifyError(parsed.error)}`);
      }
      const { confirm, ...rest } = parsed.data as Record<string, unknown> & { confirm?: string };
      const args = rest as z.infer<S>;
      try {
        const effect =
          typeof def.effect === 'function' ? await def.effect(args, ctx.deps) : def.effect;
        if ((effect === 'draft' || effect === 'live') && isReadOnly(ctx.deps.env)) {
          return fail(
            'Read-only mode is on (APPFORGE_READ_ONLY), and this would change App Store Connect.',
          );
        }
        if (effect === 'live' || def.confirmFirst) {
          if (confirm === undefined) {
            const preview = await def.preview!(args, ctx.deps, ctx);
            const issued = ctx.confirms.issue(def.name, args, preview);
            return ok({
              needsConfirm: true,
              preview,
              confirm: issued.confirm,
              expiresAt: issued.expiresAt,
              instruction: CONFIRM_INSTRUCTION,
            });
          }
          let shown: string | undefined;
          try {
            shown = ctx.confirms.redeem(def.name, args, confirm);
          } catch (err) {
            if (err instanceof ConfirmError && err.code === 'mismatch') {
              return fail(
                'That confirm value was issued for different arguments. Call again without confirm to preview this exact change.',
              );
            }
            return fail(
              'That confirm value is not valid any more. Call again without confirm to get a fresh preview.',
            );
          }
          // The user agreed to one preview. If a newer build, another tester list or a different
          // state would make this do something else now, show them that instead of doing it.
          if (shown !== undefined) {
            const now = await def.preview!(args, ctx.deps, ctx);
            if (previewHash(now) !== shown) {
              const issued = ctx.confirms.issue(def.name, args, now);
              return ok({
                needsConfirm: true,
                changed: CHANGED_NOTE,
                preview: now,
                confirm: issued.confirm,
                expiresAt: issued.expiresAt,
                instruction: CONFIRM_INSTRUCTION,
              });
            }
          }
        }
        return ok(await def.handler(args, ctx.deps, ctx));
      } catch (err) {
        return fail(formatError(err));
      }
    },
  };
}
