/**
 * Runs one catalog operation by name. Every App Store Connect call in the
 * server goes through here, so a wrong operation name, query parameter or
 * missing body is caught before anything is sent.
 */
import type { Deps } from '../core/deps.js';
import { ascRequest, type AscResponse, type QueryValue } from '../core/http.js';
import { findOperation, type CatalogOperation } from './catalog.js';

export interface OperationArgs {
  pathParams?: Record<string, string>;
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** For downloads: the Accept header to send, and whether to return the bytes as they are. */
  accept?: string;
  raw?: boolean;
}

export function requireOperation(name: string): CatalogOperation {
  const op = findOperation(name);
  if (!op) {
    throw new Error(`There is no operation called ${name}. Use asc_search to find the right name.`);
  }
  return op;
}

export function checkOperationArgs(op: CatalogOperation, args: OperationArgs): void {
  const queryNames = new Set(op.params.filter((p) => p.in === 'query').map((p) => p.name));
  for (const key of Object.keys(args.query ?? {})) {
    if (!queryNames.has(key)) {
      const known = [...queryNames].sort().join(', ') || 'none';
      throw new Error(`${key} is not a query parameter of ${op.name}. It takes: ${known}.`);
    }
  }
  for (const p of op.params) {
    if (p.in === 'path' && !args.pathParams?.[p.name]) {
      throw new Error(`missing path parameter: ${p.name}`);
    }
  }
  if (args.body !== undefined && !op.bodySchema) {
    throw new Error(`${op.name} does not take a body.`);
  }
  if (args.body === undefined && op.bodySchema) {
    throw new Error(`${op.name} needs a body. Use asc_describe to see its shape.`);
  }
}

export async function callOperation<T = any>( // eslint-disable-line @typescript-eslint/no-explicit-any
  deps: Deps,
  name: string,
  args: OperationArgs = {},
): Promise<AscResponse<T>> {
  const op = requireOperation(name);
  checkOperationArgs(op, args);
  return ascRequest<T>(deps, {
    method: op.method,
    path: op.path,
    ...(args.pathParams ? { pathParams: args.pathParams } : {}),
    ...(args.query ? { query: args.query } : {}),
    ...(args.body !== undefined ? { body: args.body } : {}),
    ...(args.accept ? { accept: args.accept } : {}),
    ...(args.raw ? { raw: true } : {}),
  });
}

interface Page {
  data?: unknown;
  included?: unknown[];
  links?: { next?: string };
}

/** Follows links.next for a list operation and returns every item, up to maxPages. */
export async function listAll<T = any>( // eslint-disable-line @typescript-eslint/no-explicit-any
  deps: Deps,
  name: string,
  args: OperationArgs = {},
  maxPages = 10,
): Promise<{ data: T[]; included: any[]; moreAvailable: boolean; pagesFetched: number }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  let res = await callOperation<Page>(deps, name, args);
  const data: T[] = [];
  const included: unknown[] = [];
  let pagesFetched = 0;
  for (;;) {
    pagesFetched++;
    const body = res.body ?? {};
    if (Array.isArray(body.data)) data.push(...(body.data as T[]));
    else if (body.data != null) data.push(body.data as T);
    if (Array.isArray(body.included)) included.push(...body.included);
    const next = body.links?.next;
    if (!next) return { data, included, moreAvailable: false, pagesFetched };
    if (pagesFetched >= maxPages) return { data, included, moreAvailable: true, pagesFetched };
    res = await ascRequest<Page>(deps, { method: 'GET', nextUrl: next });
  }
}
