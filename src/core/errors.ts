import { redact } from './redact.js';

export interface AscApiError {
  status?: string;
  code?: string;
  title?: string;
  detail?: string;
  source?: unknown;
  meta?: unknown;
}

export const NOT_ACCEPTED_MESSAGE =
  "Apple did not accept this key (401). Check that it is an App Store Connect API key, that the key ID and issuer ID belong to it, that the key has not been revoked, and that this computer's clock is right. If other calls work with this key, it is not allowed to use this part of the API (an individual key cannot reach provisioning, for example).";

/** Which field or parameter an error is about: "/data/attributes/whatsNew" to "whatsNew". */
function whereOf(source: unknown): string {
  if (!source || typeof source !== 'object') return '';
  const { pointer, parameter } = source as { pointer?: unknown; parameter?: unknown };
  if (typeof parameter === 'string' && parameter) return parameter;
  if (typeof pointer === 'string' && pointer) return pointer.split('/').filter(Boolean).at(-1) ?? '';
  return '';
}

/** The reasons Apple attaches to a refusal, such as why a version cannot be submitted. */
function associated(meta: unknown): string[] {
  const groups = (meta as { associatedErrors?: unknown } | undefined)?.associatedErrors;
  if (!groups || typeof groups !== 'object') return [];
  const reasons: string[] = [];
  for (const list of Object.values(groups)) {
    if (!Array.isArray(list)) continue;
    for (const item of list as AscApiError[]) {
      const text = item?.detail ?? item?.title ?? item?.code;
      if (typeof text !== 'string' || !text) continue;
      const where = whereOf(item.source);
      reasons.push(`${text.replace(/\.+$/, '')}${where ? ` (${where})` : ''}`);
    }
  }
  return [...new Set(reasons)].slice(0, 30);
}

function describe(e: AscApiError): string {
  const head = [e.code, e.title].filter(Boolean).join(': ');
  const where = whereOf(e.source);
  const reasons = associated(e.meta);
  return [
    head ? `${head.replace(/\.+$/, '')}.` : '',
    e.detail ?? '',
    where ? `(${where})` : '',
    reasons.length ? `Reasons: ${reasons.join('; ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** An error response from App Store Connect. */
export class AscHttpError extends Error {
  readonly status: number;
  readonly method: string;
  readonly path: string;
  readonly requestId?: string;
  readonly errors: AscApiError[];

  constructor(init: {
    status: number;
    method: string;
    path: string;
    requestId?: string;
    errors?: AscApiError[];
  }) {
    const errors = init.errors ?? [];
    let message: string;
    if (init.status === 401) {
      message = NOT_ACCEPTED_MESSAGE;
    } else {
      const details = errors.map(describe).filter(Boolean).join('; ');
      message =
        `App Store Connect refused ${init.method} ${init.path} (${init.status})` +
        (details ? `: ${details}` : '') +
        (init.requestId ? ` [request ${init.requestId}]` : '');
    }
    super(message);
    this.name = 'AscHttpError';
    this.status = init.status;
    this.method = init.method;
    this.path = init.path;
    this.requestId = init.requestId;
    this.errors = errors;
  }
}

/** A plain-words message for any thrown value, with secrets stripped. */
export function formatError(err: unknown): string {
  return redact(err instanceof Error ? err.message : String(err));
}
