/**
 * The one client for App Store Connect.
 * Adapted from devinwang/app-store-connect-mcp src/utils/http.ts (MIT),
 * with the injected fetch in place of undici.
 *
 * The signed token is only ever sent to BASE_URL.
 */
import { resolveAccount } from './accounts.js';
import type { Deps } from './deps.js';
import { AscHttpError, type AscApiError } from './errors.js';
import { clearTokens, getToken } from './jwt.js';

export const BASE_URL = 'https://api.appstoreconnect.apple.com';
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 3;
const RETRYABLE = new Set([429, 502, 503, 504]);

export type QueryValue = string | number | boolean | string[] | undefined;

export interface AscRequestInit {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Templated path such as "/v1/apps/{id}". */
  path?: string;
  pathParams?: Record<string, string>;
  /** Keys as Apple writes them, for example "filter[platform]". */
  query?: Record<string, QueryValue>;
  /** A links.next value. Used instead of path and query. */
  nextUrl?: string;
  body?: unknown;
  accept?: string;
  /** Return the response as a Buffer instead of parsed JSON. */
  raw?: boolean;
  timeoutMs?: number;
}

export interface AscResponse<T> {
  status: number;
  body: T;
  requestId?: string;
}

function fillPath(path: string, params: Record<string, string> | undefined): string {
  return path.replace(/\{([^}]+)\}/g, (_m, name: string) => {
    const value = params?.[name];
    if (value === undefined || value === null || value === '') {
      throw new Error(`missing path parameter: ${name}`);
    }
    // encodeURIComponent leaves dots alone, and a URL folds "." and ".." away.
    if (/^\.+$/.test(String(value))) throw new Error(`"${value}" is not a valid ${name}.`);
    return encodeURIComponent(String(value));
  });
}

function encodeQuery(query: Record<string, QueryValue> | undefined): string {
  if (!query) return '';
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    const text = Array.isArray(value) ? value.join(',') : String(value);
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(text)}`);
  }
  return pairs.length ? `?${pairs.join('&')}` : '';
}

function checkedNextUrl(nextUrl: string): URL {
  let url: URL | undefined;
  try {
    url = new URL(nextUrl);
  } catch {
    url = undefined;
  }
  if (!url || url.origin !== BASE_URL) {
    throw new Error(
      'Refusing to follow a paging link that is not on api.appstoreconnect.apple.com',
    );
  }
  return url;
}

function backoff(attempt: number, retryAfter: string | null): number {
  const seconds = Number(retryAfter);
  if (retryAfter && Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 30_000);
  return Math.min(1000 * 2 ** attempt, 10_000);
}

function isNetworkError(err: unknown): boolean {
  if (err instanceof AscHttpError) return false;
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network/i.test(
      `${err.message} ${(err as { cause?: { code?: string } }).cause?.code ?? ''}`,
    )
  );
}

export async function ascRequest<T = unknown>(
  deps: Deps,
  init: AscRequestInit,
): Promise<AscResponse<T>> {
  let url: string;
  let shownPath: string;
  if (init.nextUrl !== undefined) {
    const next = checkedNextUrl(init.nextUrl);
    url = next.toString();
    shownPath = next.pathname;
  } else {
    if (!init.path) throw new Error('ascRequest needs a path or a nextUrl');
    shownPath = fillPath(init.path, init.pathParams);
    url = `${BASE_URL}${shownPath}${encodeQuery(init.query)}`;
  }
  const account = resolveAccount(deps);
  const hasBody = init.body !== undefined;
  // A change that may have reached Apple is never sent again: only a read is safe to repeat.
  const isRead = init.method === 'GET';
  let retriedAuth = false;
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res: Response;
    try {
      res = await deps.fetch(url, {
        method: init.method,
        headers: {
          authorization: `Bearer ${getToken(deps, account)}`,
          accept: init.accept ?? 'application/json',
          ...(hasBody ? { 'content-type': 'application/json' } : {}),
        },
        body: hasBody ? JSON.stringify(init.body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      lastError = err;
      if (!isRead && isNetworkError(err)) {
        throw new Error(
          `App Store Connect did not answer ${init.method} ${shownPath}, so it is not known whether the change went through. Check before trying again.`,
        );
      }
      if (!isNetworkError(err) || attempt >= MAX_RETRIES) break;
      await deps.sleep(backoff(attempt, null));
      continue;
    }

    const requestId =
      res.headers.get('x-apple-request-id') ?? res.headers.get('x-request-id') ?? undefined;

    // 429 means Apple did not take the request, so it is safe to repeat whatever the method.
    if ((res.status === 429 || (isRead && RETRYABLE.has(res.status))) && attempt < MAX_RETRIES) {
      await res.arrayBuffer().catch(() => undefined);
      await deps.sleep(backoff(attempt, res.headers.get('retry-after')));
      continue;
    }
    if (res.status === 401 && !retriedAuth) {
      retriedAuth = true;
      clearTokens();
      await res.arrayBuffer().catch(() => undefined);
      attempt--;
      continue;
    }

    if (res.status >= 400) {
      let errors: AscApiError[] = [];
      try {
        const parsed = JSON.parse(await res.text()) as { errors?: AscApiError[] };
        if (Array.isArray(parsed.errors)) errors = parsed.errors;
      } catch {
        // No JSON body: the status is all we have.
      }
      throw new AscHttpError({
        status: res.status,
        method: init.method,
        path: shownPath,
        ...(requestId ? { requestId } : {}),
        errors,
      });
    }

    let body: unknown;
    if (init.raw) {
      body = Buffer.from(await res.arrayBuffer());
    } else {
      const text = await res.text();
      if (!text) body = null;
      else {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }
    }
    return { status: res.status, body: body as T, ...(requestId ? { requestId } : {}) };
  }
  throw lastError ?? new Error('The request to App Store Connect did not complete.');
}
