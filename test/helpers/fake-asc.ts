import { join } from 'node:path';
import { addAccount } from '../../src/core/accounts.js';
import type { Deps } from '../../src/core/deps.js';
import { tempDir, testDeps } from './deps.js';
import { makeTestKey } from './keys.js';
import { ZERO_ISSUER } from './samples.js';

export interface FakeRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}
export interface FakeResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}
export interface FakeCall {
  method: string;
  url: string;
  authorization: string | null;
  body: unknown;
}
export interface Fake {
  fetch: typeof fetch;
  calls: FakeCall[];
}

/** A stand-in for App Store Connect: every request goes to the handler. */
export function fakeAsc(handler: (req: FakeRequest) => FakeResponse | Promise<FakeResponse>): Fake {
  const calls: FakeCall[] = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
    const headers = new Headers(init?.headers);
    const method = (init?.method ?? 'GET').toUpperCase();
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    } else if (init?.body != null) {
      body = init.body;
    }
    calls.push({ method, url: url.toString(), authorization: headers.get('authorization'), body });
    const res = await handler({ method, url, headers, body });
    const text =
      res.body === undefined ? '' : typeof res.body === 'string' || res.body instanceof Uint8Array ? res.body : JSON.stringify(res.body);
    return new Response(res.status === 204 || text === '' ? null : (text as BodyInit), {
      status: res.status,
      headers: res.headers,
    });
  }) as typeof fetch;
  return { fetch: fakeFetch, calls };
}

/** Test deps with the fake network and one team account on a throwaway key. */
export function depsWithAccount(fake: Fake, overrides: Partial<Deps> = {}): Deps {
  const home = tempDir();
  const deps = testDeps({ env: { HOME: home }, fetch: fake.fetch, ...overrides });
  const { keyPath } = makeTestKey(join(home, 'keys'));
  addAccount(deps, { name: 'main', keyId: 'ABCDE12345', issuerId: ZERO_ISSUER, keyPath });
  return deps;
}
