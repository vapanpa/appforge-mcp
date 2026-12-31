import { ConfirmStore } from '../../src/core/policy.js';
import type { ToolContext, ToolResult } from '../../src/core/tool.js';
import type { Deps } from '../../src/core/deps.js';
import { testDeps } from './deps.js';
import { depsWithAccount, type Fake } from './fake-asc.js';

export function ctxOf(deps: Deps): ToolContext {
  return { deps, confirms: new ConfirmStore(deps.now) };
}
export function ctx(env: Record<string, string | undefined> = {}): ToolContext {
  return ctxOf(testDeps({ env }));
}
export function ctxWith(fake: Fake, overrides: Partial<Deps> = {}): ToolContext {
  return ctxOf(depsWithAccount(fake, overrides));
}
/** The JSON a tool returned. */
export function text(result: ToolResult): any {
  return JSON.parse(result.content[0]!.text);
}
/** The plain text a tool returned. */
export function raw(result: ToolResult): string {
  return result.content[0]!.text;
}
